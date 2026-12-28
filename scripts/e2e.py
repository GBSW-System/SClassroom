"""Only runs in the private Compose probe. Never supply real accounts or a deployment URL."""

import json
import secrets
import sys
import time
import uuid
from datetime import datetime, timedelta, timezone
from pathlib import Path

sys.path.insert(0, "/suite")
from probe import STATE, client, config, core, delegate, register, soj, sql

scl = client(8083, "/api/scl")
state = json.loads(STATE.read_text())
admin = state["admin"]
groups = "/admin/directory/groups"


def save():
    STATE.write_text(json.dumps(state))


def fixture_user(name, index, kind="STUDENT"):
    creds = {"loginId": "lab-" + name, "password": secrets.token_urlsafe(32)}
    uid = core(
        "POST",
        "/academic/users",
        admin,
        {"name": name, "accountType": kind, "profileNumber": f"lab-{index}"},
        201,
    )["id"]
    invitation = core(
        "POST",
        f"/admin/users/{uid}/invitations",
        admin,
        {"loginId": creds["loginId"]},
        201,
    )
    core(
        "POST",
        "/auth/activate",
        body={"token": invitation["token"], "newPassword": creds["password"]},
        status=204,
    )
    state[name + "_id"] = uid
    state[name + "_credentials"] = creds
    state[name] = core("POST", "/auth/login", body=creds)["accessToken"]
    save()
    return uid


def setup():
    if "scl" not in state:
        state["scl"] = register(
            admin, "scl", ["ports.report", "groups.teach", "groups.self"]
        )
        save()
    project = state["soj"]
    if "scoped" not in state:
        core(
            "PUT",
            f"/admin/services/{project['id']}/accounts/{project['accountId']}/scopes",
            admin,
            {
                "expectedRevision": 1,
                "scopes": [
                    "ports.report",
                    "oj.self",
                    "oj.manage",
                    "notifications.send",
                    "groups.teach",
                    "groups.self",
                ],
            },
        )
        state["scoped"] = True
        save()
    if "created" not in state:
        password = secrets.token_hex(32)
        sql(
            "postgres",
            f"CREATE ROLE scl LOGIN PASSWORD '{password}'; CREATE DATABASE scl OWNER scl; "
            "REVOKE CONNECT ON DATABASE scl FROM PUBLIC; GRANT CONNECT ON DATABASE scl TO scl;",
        )
        sql("scl", "CREATE EXTENSION pg_stat_statements")
        config(
            "scl",
            SPRING_DATASOURCE_URL="jdbc:postgresql://db:5432/scl",
            SPRING_DATASOURCE_USERNAME="scl",
            SPRING_DATASOURCE_PASSWORD=password,
            SBE_API_URL="http://127.0.0.1:8080/api/sbe",
            SBE_ALLOW_LOOPBACK_HTTP="true",
            SBE_SERVICE_ID=state["scl"]["id"],
            SBE_SERVICE_TOKEN=state["scl"]["accessToken"],
            SCL_SOJ_URL="http://127.0.0.1:8082/api/soj",
            SCL_SOJ_SERVICE_ID=project["id"],
        )
        state["created"] = True
        save()
    if "teacher" not in state:
        fixture_user("teacher", 3, "TEACHER")
    teacher = state["teacher_id"]
    if "teacher_grant" not in state:
        pid = int(
            sql("core", "SELECT id FROM permissions WHERE code='school.groups.teach'")
        )
        core(
            "PUT",
            f"/admin/users/{teacher}/permissions/{pid}",
            admin,
            {"effect": "ALLOW"},
            204,
        )
        state["teacher_grant"] = True
        save()
    for idx, name in enumerate(["second", "individual", "family"], 4):
        if name not in state:
            fixture_user(name, idx)
    if "rooms" not in state:
        today = datetime.now(timezone(timedelta(hours=9))).date()
        year = today.year - int(today.month < 3)
        first = int(sql("core", "SELECT min(id) FROM school_classes"))
        second = core(
            "POST",
            f"/academic/years/{year}/classes",
            admin,
            {"grade": 1, "number": 2},
            201,
        )["id"]
        core(
            "PUT",
            f"/academic/students/{state['second_id']}/years/{year}/placement",
            admin,
            {
                "expectedRevision": 0,
                "effectiveDate": f"{year}-03-01",
                "classId": second,
                "studentNumber": 1,
            },
        )
        state["rooms"] = [first, second]
        save()
    state.setdefault("groups", [])
    for index, rid in enumerate(state["rooms"]):
        if len(state["groups"]) > index:
            continue
        for app in ("scl", "soj"):
            if app == "soj" and not index:
                continue
            core(
                "PUT",
                f"/admin/services/{state[app]['id']}/roster-scopes/{rid}",
                admin,
                {"expectedRevision": index},
            )
        group = core(
            "POST", groups + "/resolve", admin, {"kind": "CLASS", "sourceId": rid}
        )["groupId"]
        core("PUT", f"{groups}/{group}/teachers/{teacher}", admin, {})
        state["groups"].append(group)
        save()
    if "extra" not in state:
        extra = core(
            "POST",
            groups,
            admin,
            {
                "name": "individuals",
                "userIds": [state["individual_id"], state["second_id"]],
            },
            201,
        )["groupId"]
        core("PUT", f"{groups}/{extra}/teachers/{teacher}", admin, {})
        for app in ("scl", "soj"):
            core("PUT", f"{groups}/{extra}/services/{state[app]['id']}", admin, {})
        state["extra"] = extra
        save()
    print("Learning fixture ready, two classes and an overlapping custom group.")


def identity(who):
    scope = "groups.teach" if who in ("teacher", "peer") else "groups.self"
    token = delegate(state[who], state["scl"], scope)
    exam = delegate(state[who], state["soj"], scope)

    def call(path, body=None, status=200, method=None):
        return scl(
            method or ("GET" if body is None else "POST"),
            path,
            token,
            body,
            status,
            {
                "X-Teaching": str(who in ("teacher", "peer")).lower(),
                "X-Exam-Token": exam,
            },
        )

    call.exam = exam
    return call


def selection():
    return {
        "groupIds": state["groups"],
        "userIds": [state["student_id"], state["individual_id"]],
        "excludeUserIds": [state["control_id"]],
        "mode": "SYNC",
    }


def classroom():
    login = scl(
        "POST", "/session", body=dict(state["teacher_credentials"], teacher=True)
    )
    assert login["userId"] == state["teacher_id"] and login["examToken"]
    key = {"logoutKey": login["logoutKey"]}
    assert scl("POST", "/session/refresh", body=key)["teacher"]
    scl("POST", "/logout", body=key)
    scl("POST", "/session/refresh", body=key, status=401)
    teach, first, second, control, family = map(
        identity, ["teacher", "student", "second", "control", "family"]
    )
    uid = state["student_id"]
    assert len(teach("/directory/groups/search", {"query": ""})["items"]) == 3
    assert len(teach("/directory/users/search", {"query": "lab-1"})["items"]) == 1
    cid = state["course"] = teach(
        "/courses", dict(title="Math", description="2026", **selection())
    )["id"]
    save()
    c = f"/courses/{cid}"

    def manage(action, **data):
        return teach(c + "/manage", dict(action=action, **data))

    assert {m["userId"] for m in teach(c)["members"] if m["role"] == "STUDENT"} == {
        uid,
        state["second_id"],
        state["individual_id"],
    }
    assert not first(c)["members"]
    control(c, status=404)
    first(c + "/manage", {"action": "ARCHIVE"}, 403)
    manage("GROUP", name="empty", userIds=[])
    empty = teach(c)["groups"][0]["id"]
    teach(
        c + "/activities",
        {"kind": "MATERIAL", "title": "empty", "groupIds": [empty]},
        400,
    )
    manage("GROUP", name="part", userIds=[uid])
    group = teach(c)["groups"][-1]["id"]
    manage("SETTINGS", weights={"work": 60, "test": 40}, posting="ALL")
    manage("TOPIC", name="Math")
    manage("PERIOD", name="fall", startDate="2026-09-01", endDate="2027-01-01")
    period = teach(c)["periods"][0]["id"]
    file = teach("/files", {"name": "one.txt", "data": "MQo="})["id"]
    aid = teach(
        c + "/activities",
        {
            "kind": "ASSIGNMENT",
            "title": "select",
            "points": 100,
            "category": "work",
            "fileIds": [file],
            "groupIds": [group],
            "periodId": period,
            "perStudentCopy": True,
            "draft": True,
            "rubric": [{"label": "A", "points": 40}, {"label": "B", "points": 60}],
        },
    )["items"][0]["id"]
    a = f"/activities/{aid}"
    first(a, status=403)
    teach(a + "/publish", {})
    first(a + "/comments", {"body": "Question"})
    copy = first(a)["files"][0]["id"]
    assert copy != file and first(a)["files"][0]["id"] == copy
    second(a, status=403)
    second(f"/files/{copy}", status=403)
    first(f"/files/{file}", status=403)
    assert all(x["id"] != aid for x in second(c + "/activities")["items"])
    assert any(x["id"] == aid for x in first("/todo")["items"])
    first(f"/notifications/{aid}/read", {}, method="PUT")
    assert any(
        n["activityId"] == aid and n["read"] for n in first("/notifications")["items"]
    )
    first(a + "/submit", {"action": "SAVE", "body": "private"})
    assert "private" not in str(teach(a))
    submitted = first(
        a + "/submit", {"action": "SUBMIT", "body": "original", "version": 1}
    )
    assert submitted["version"] == 2
    first(a + "/submit", {"action": "WITHDRAW"})
    first(a + "/submit", {"action": "SUBMIT", "body": "final"})
    ret = {
        "userId": uid,
        "marks": [35, 50],
        "score": 85,
        "feedback": "only-first",
        "version": 4,
    }
    teach(a + "/return", dict(ret, version=2), 409)
    assert teach(a + "/return", ret)["score"] == 85
    teach(a + "/return", ret, 409)
    assert len(first(a + f"/history?userId={uid}")["items"]) == 5
    assert len(teach(a + f"/history?userId={uid}")["items"]) == 4
    assert "only-first" not in str(second(c + "/grades"))
    assert first(c + f"/grades?periodId={period}")["items"][0]["average"] == 85
    guardian = {"action": "GUARDIAN", "userId": state["family_id"], "studentId": uid}
    teach(c + "/manage", guardian, 403)
    sql(
        "scl",
        f"""INSERT INTO verified_guardians VALUES({uid},{state["family_id"]},'family',now()+interval '1 day')
                 ON CONFLICT DO NOTHING""",
    )
    teach(c + "/manage", guardian)
    summary = family(c + "/grades")["items"]
    assert (
        len(summary) == 1
        and summary[0]["userId"] == uid
        and "only-first" not in str(summary)
    )
    family(a, status=403)
    manage("REVOKE_GUARDIAN", userId=state["family_id"], studentId=uid)
    family(c, status=404)
    sql("scl", "DELETE FROM verified_guardians")
    quiz = teach(
        c + "/activities",
        {
            "kind": "QUIZ",
            "title": "Quiz",
            "category": "test",
            "points": 50,
            "questions": [{"prompt": "one", "choices": ["A", "B"], "answer": 1}],
        },
    )["items"][0]["id"]
    assert "answer" not in first(f"/activities/{quiz}")["questions"][0]
    assert (
        first(f"/activities/{quiz}/submit", {"action": "SUBMIT", "answers": [1]})[
            "score"
        ]
        == 50
    )
    assert first(c + "/grades")["items"][0]["average"] == 91
    assert len(teach(c + "/grades")["items"]) == 3
    second(c + "/grades.csv", status=403)
    template = manage("TEMPLATE", title="Blank")["id"]
    other = teach(f"/templates/{template}/use", {"title": "Blank"})["id"]
    new = f"/courses/{other}"
    copies = teach(new + "/activities")["items"]
    assert (
        len(copies) == 1
        and copies[0]["state"] == "DRAFT"
        and "only-first" not in str(copies)
    )
    code = teach(new + "/invites", {"hours": 1})["code"]
    control("/join", {"code": code})
    assert control(new)["role"] == "STUDENT"
    teach(new + "/manage", {"action": "REMOVE", "userId": state["control_id"]})
    control("/join", {"code": code}, 409)
    manage("ARCHIVE")
    first(a + "/submit", {"action": "SUBMIT", "body": "no"}, 409)
    manage("RESTORE")
    print(
        "SCL login, merged roster, private teams, files, quiz, weighted grades, draft privacy, history, guardian, invitation, template, archive OK"
    )


def exams():
    sys.path.insert(0, "/state")
    import verify_exams as mock

    mock.WORKER_KEY = state["judge_key"]
    t, s1, s2, x = map(identity, ["teacher", "student", "second", "control"])
    cid = state["course"]
    c = f"/courses/{cid}"
    group = soj(
        "POST", "/teaching/groups", t.exam, dict(name="independent", **selection()), 201
    )
    assert len(group["items"]) == 3
    now = datetime.now(timezone.utc)
    problem = {
        "title": "private task",
        "statement": "private text",
        "inputDescription": "in",
        "outputDescription": "out",
        "points": 75,
        "timeLimitMs": 1000,
        "memoryLimitKib": 32768,
        "testCases": [{"inputBase64": "MQo=", "outputBase64": "Mgo="}],
    }
    paper = soj(
        "POST",
        "/teaching/exams",
        t.exam,
        {
            "groupId": group["id"],
            "title": "test",
            "notice": "notice",
            "startsAt": (now - timedelta(seconds=5)).isoformat(),
            "endsAt": (now + timedelta(minutes=10)).isoformat(),
            "attemptLimit": 1,
            "languages": ["PY3"],
            "problems": [problem],
        },
        201,
    )
    eid = paper["id"]
    q = paper["problems"][0]["id"]
    teacher = f"/teaching/exams/{eid}"
    student = f"/exams/{eid}"
    soj("POST", teacher + "/publish", t.exam)
    data = {"kind": "EXAM", "title": "Exam", "category": "test", "examId": eid}
    t(c + "/activities", dict(data, userIds=[state["student_id"]]), 400)
    act = t(c + "/activities", data)["items"][0]
    assert act["points"] == 75
    a = f"/activities/{act['id']}"

    def score(person):
        marks = person(c + "/grades")["items"]
        assert len(marks) == 1
        return next(
            g["score"] for g in marks[0]["grades"] if g["activityId"] == act["id"]
        )

    assert score(s1) is None
    soj("POST", student + "/enter", x.exam, status=403)
    soj("GET", teacher + "/gradebook", s1.exam, status=401)
    submitted = []
    for person in (s1, s2):
        soj("POST", student + "/enter", person.exam)
        payload = {"problemId": q, "language": "PY3", "sourceCode": mock.SOURCE}
        key = {"Idempotency-Key": str(uuid.uuid4())}
        sid = soj("POST", student + "/submissions", person.exam, payload, 201, key)[
            "id"
        ]
        assert (
            soj("POST", student + "/submissions", person.exam, payload, 200, key)["id"]
            == sid
        )
        submitted.append(sid)
    soj("POST", teacher + "/close", t.exam, {"reason": "end of isolated test"})

    def grade(count, expected):
        mock.grade(9999, f"exam{q}r1", count, wrong=expected == 0)
        for _ in range(60):
            book = soj("GET", teacher + "/gradebook", t.exam)
            if sum(r["score"] == expected for r in book["items"]) == count:
                break
            time.sleep(0.05)
        else:
            raise RuntimeError("Grade not received")

    grade(2, 75)
    soj("GET", student + "/result", s1.exam, status=403)

    def release():
        soj("PUT", teacher + "/release", t.exam, {"released": True})
        from concurrent.futures import ThreadPoolExecutor

        with ThreadPoolExecutor(max_workers=4) as pool:
            imports = list(pool.map(lambda _: t(a + "/sync", {}), range(8)))
        assert sum(reply["changed"] for reply in imports) == 1
        assert len({reply["revision"] for reply in imports}) == 1

    release()
    assert score(s1) == 75 and score(s2) == 75
    soj("POST", teacher + f"/submissions/{submitted[0]}/rejudge", t.exam)
    assert score(s1) is None and score(s2) is None
    grade(1, 0)
    release()
    assert score(s1) == 0 and score(s2) == 75
    assert s1(a)["submissions"][0]["userId"] == state["student_id"]
    assert s2(a)["submissions"][0]["score"] == 75
    mixed = scl(
        "GET",
        a,
        delegate(state["student"], state["scl"], "groups.self"),
        headers={"X-Exam-Token": s2.exam},
    )
    assert mixed["submissions"] == [] and mixed.get("score") is None
    assert (
        sql("scl", f"SELECT count(*) FROM exam_imports WHERE activity_id={act['id']}")
        == "3"
    )
    soj("PUT", teacher + "/release", t.exam, {"released": False})
    assert score(s2) is None
    x(a, status=404)
    print(
        "Core + SOJ + SCL: wrong roster rejected; 2 submissions/replays, late mock grading, release, rejudge 75→0, sibling 75, unpublish OK"
    )


def shared(ids):
    group = core(
        "POST",
        groups,
        admin,
        {"name": "Lab " + secrets.token_hex(4), "userIds": ids},
        201,
    )
    gid = group["groupId"]
    core("PUT", f"{groups}/{gid}/teachers/{state['teacher_id']}", admin, {})
    core("PUT", f"{groups}/{gid}/services/{state['scl']['id']}", admin, {})
    return group


def revoke():
    teacher, student = identity("teacher"), identity("student")
    uid = state["student_id"]
    original = shared([uid])
    gid = original["groupId"]
    data = {"title": "Live", "groupIds": [gid], "mode": "SYNC"}
    live = "/courses/" + str(teacher("/courses", data)["id"])
    frozen = "/courses/" + str(teacher("/courses", dict(data, mode="SNAPSHOT"))["id"])
    empty = "/courses/" + str(
        teacher("/courses", dict(data, excludeUserIds=[uid]))["id"]
    )
    assert len(teacher(empty)["members"]) == 1
    student(empty, status=404)
    invitation = teacher(empty + "/invites", {"hours": 1})
    student("/join", {"code": invitation["code"]}, 409)
    teacher(live + "/manage", {"action": "GROUP", "name": "team", "userIds": [uid]})
    activity = {
        "kind": "QUESTION",
        "groupIds": [teacher(live)["groups"][0]["id"]],
        "title": "one",
    }
    aid = teacher(live + "/activities", activity)["items"][0]["id"]
    student(f"/activities/{aid}/submit", {"action": "SUBMIT", "body": "preserve"})
    stamp = core(
        "PUT",
        f"{groups}/{gid}/members",
        admin,
        {"userIds": [], "expectedRevision": original["revision"]},
    )
    student(live, status=404)
    student(f"/activities/{aid}", status=404)
    student(frozen)
    teacher(live + "/activities", activity, status=400)
    core(
        "PUT",
        f"{groups}/{gid}/members",
        admin,
        {"userIds": [uid], "expectedRevision": stamp["revision"]},
    )
    assert student(f"/activities/{aid}")["submissions"][0]["body"] == "preserve"
    for path in [f"services/{state['scl']['id']}", f"teachers/{state['teacher_id']}"]:
        core("DELETE", f"{groups}/{gid}/{path}", admin)
        for course in [live, frozen]:
            student(course, status=404)
            teacher(course + "/grades", status=403)
        core("PUT", f"{groups}/{gid}/{path}", admin, {})
    assert student(f"/activities/{aid}")["submissions"][0]["body"] == "preserve"
    print(
        "Empty selection, SYNC departure/resume, frozen roster, teacher/service revocation, preserved work OK"
    )


def seed():
    # Only bulk load artificial records into this disposable test database. Runtime traffic uses REST.
    users = list(
        map(
            int,
            sql(
                "core",
                """
        INSERT INTO users(name,account_type,status)
        SELECT 'fixture-'||n,'STUDENT','ACTIVE' FROM generate_series(1,99) n RETURNING id;
    """,
            ).splitlines(),
        )
    )
    uid = state["student_id"]
    members = [uid, *users]
    g1 = shared(members[:80])
    g2 = shared(members[20:])
    teacher = identity("teacher")
    cid = teacher(
        "/courses",
        {
            "title": "Benchmark",
            "mode": "SYNC",
            "groupIds": [g1["groupId"], g2["groupId"]],
            "userIds": [uid],
        },
    )["id"]
    state["bench"] = cid
    save()
    sql(
        "scl",
        f"""
        WITH a AS (
            INSERT INTO activities(course_id,author_id,kind,title,content,draft,publish_at,points,all_students)
            SELECT {cid},{state["teacher_id"]},'ASSIGNMENT','Task '||n,'{{"category":"math","body":"one"}}',false,
              now()-n*interval '1 hour',100,true FROM generate_series(1,60) n RETURNING id
        )
        INSERT INTO attempts(activity_id,user_id,version,status,body,answers,files,score,submitted_at,late,actor_id)
        SELECT id,u,v,CASE WHEN v=3 THEN 'RETURNED' ELSE 'SUBMITTED' END,'text','[]','[]',
          CASE WHEN v=3 THEN (u+id)%101 END,now(),false,{state["teacher_id"]}
        FROM a CROSS JOIN unnest(ARRAY{members}) u CROSS JOIN generate_series(1,3) v;
        ANALYZE activities; ANALYZE attempts;
    """,
    )
    print("100 distinct students, 2 groups of 80, 60 assignments, 18000 submissions")


def bench():
    import hashlib
    import math
    from concurrent.futures import ThreadPoolExecutor

    teacher, student = identity("teacher"), identity("student")
    cid = state["bench"]
    n = int(sys.argv[2]) if len(sys.argv) > 2 else 40
    ref = Path("/state/results.json")
    previous = json.loads(ref.read_text()) if ref.exists() else {}
    outputs = {}

    def count():
        return int(
            sql(
                "scl",
                """SELECT coalesce(sum(calls),0) FROM pg_stat_statements s JOIN pg_roles r ON r.oid=s.userid
           WHERE r.rolname='scl' AND s.query ILIKE 'SELECT %' AND s.query NOT LIKE 'SELECT 1%'""",
            )
        )

    for name, who, url in [
        ("home", student, "/courses"),
        ("roster", teacher, f"/courses/{cid}"),
        ("activities", student, f"/courses/{cid}/activities"),
        ("grades", teacher, f"/courses/{cid}/grades"),
    ]:

        def run(i, who=who, url=url, name=name):
            start = time.perf_counter()
            obj = who(url)
            dt = 1000 * (time.perf_counter() - start)
            if name == "grades":
                assert len(obj["items"]) == 100 and all(
                    len(row["grades"]) == 60 for row in obj["items"]
                )
            if name == "activities":
                assert len(obj["items"]) == 60
            digest = hashlib.sha256(
                json.dumps(obj, sort_keys=True).encode()
            ).hexdigest()
            return dt, digest

        with ThreadPoolExecutor(max_workers=4) as pool:
            list(pool.map(run, range(12)))
            before = count()
            measured = list(pool.map(run, range(n)))
            calls = count() - before
        elapsed = sorted(r[0] for r in measured)
        assert len({r[1] for r in measured}) == 1
        outputs[name] = measured[0][1]
        if name in previous:
            assert outputs[name] == previous[name], name
        if name in ("grades", "activities"):
            assert calls <= n * 4, f"Repeated SELECTs detected on {name}"
        print(
            f"{name}: n={n}, workers=4, p50={elapsed[math.ceil(0.5 * n) - 1]:.2f} p95={elapsed[math.ceil(0.95 * n) - 1]:.2f} ms, local SELECT={calls / n:.2f}, errors=0, equivalent={name in previous}",
            flush=True,
        )
    ref.write_text(json.dumps(outputs))


def enable_tools():

    target = Path("/settings/scl/env")
    state["tools"] = {
        key: secrets.token_urlsafe(32)
        for key in ("DOCUMENT", "MEETING", "SIS", "ORIGINALITY", "AI")
    }
    with target.open("a") as env:
        for key, token in state["tools"].items():
            prefix = "SCL_TOOL_" + key
            env.write(
                f"{prefix}_TOKEN={token}\n{prefix}_URL=http://127.0.0.1:9093/{key}\n"
            )
            env.write(f"{prefix}_ORIGIN=https://tools.example.invalid\n")
    save()


def tools():
    from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
    from threading import Thread

    received = []

    class Tool(BaseHTTPRequestHandler):
        def log_message(self, *args):
            pass

        def do_POST(self):
            item = json.loads(self.rfile.read(int(self.headers["Content-Length"])))
            kind = item["kind"]
            assert self.path == "/" + kind
            assert self.headers["Authorization"] == "Bearer " + state["tools"][kind]
            assert self.headers["Idempotency-Key"]
            received.append(item)
            result = {"text": "confirmed"}
            if kind in ("DOCUMENT", "MEETING"):
                result = {"url": "https://tools.example.invalid/shared"}
            if item.get("prompt") == "bad origin":
                result = {"url": "https://untrusted.example.invalid/"}
            output = json.dumps(result).encode()
            self.send_response(200)
            self.send_header("Content-Type", "application/json")
            self.send_header("Content-Length", str(len(output)))
            self.end_headers()
            self.wfile.write(output)

    with ThreadingHTTPServer(("127.0.0.1", 9093), Tool) as server:
        Thread(target=server.serve_forever, daemon=True).start()
        try:
            t, s, other = map(identity, ["teacher", "student", "second"])
            c = f"/courses/{state['course']}"
            a = next(x for x in t(c + "/activities")["items"] if x["title"] == "select")
            path = f"/activities/{a['id']}/tools"
            assert {x["key"] for x in s(path)["items"]} == {"AI", "DOCUMENT", "MEETING"}
            assert len(t(path)["items"]) == 5
            other(path, status=403)
            for name in ("DOCUMENT", "MEETING"):
                assert "url" in s(path + "/" + name, {})
                assert set(received[-1]) == {"kind", "courseId", "activityId", "role"}
            assert (
                s(path + "/AI", {"prompt": "math", "token": "do not send"})["text"]
                == "confirmed"
            )
            assert received[-1] == {"kind": "AI", "prompt": "math"}
            s(path + "/AI", {"prompt": "bad origin"}, 502)
            target = {"userId": state["student_id"], "version": 5}
            s(path + "/SIS", target, 403)
            t(path + "/ORIGINALITY", dict(target, version=4), 409)
            t(path + "/ORIGINALITY", target)
            assert received[-1] == {"kind": "ORIGINALITY", "submission": "final"}
            count = len(received)
            t(path + "/SIS", target)
            t(path + "/SIS", target)
            assert (
                len(received) == count + 1
                and received[-1]["score"] == 85
                and "feedback" not in received[-1]
            )
            assert set(received[-1]) == {
                "kind",
                "courseId",
                "activityId",
                "userId",
                "version",
                "score",
                "maxPoints",
            }
            print(
                "5 adapter contracts: launch, access, minimal payloads, stale result and SIS deduplication OK"
            )
        finally:
            server.shutdown()


def peer():
    uid = fixture_user("peer", 9, "TEACHER")
    pid = int(
        sql("core", "SELECT id FROM permissions WHERE code='school.groups.teach'")
    )
    core(
        "PUT", f"/admin/users/{uid}/permissions/{pid}", admin, {"effect": "ALLOW"}, 204
    )
    shared([uid])
    other = identity("peer")
    teacher = identity("teacher")
    group = shared([state["student_id"]])["groupId"]
    cid = teacher("/courses", {"title": "transfer", "groupIds": [group]})["id"]
    c = f"/courses/{cid}"
    teacher(c + "/manage", {"action": "ADD_TEACHER", "userId": uid})
    other(c + "/grades", status=403)
    path = f"{groups}/{group}/teachers/{uid}"
    core("PUT", path, admin, {})
    assert other(c)["role"] == "TEACHER"
    other(c + "/manage", {"action": "ARCHIVE"}, 403)
    teacher(c + "/manage", {"action": "TRANSFER", "userId": uid})
    teacher(c, status=404)
    assert other(c)["role"] == "OWNER"
    core("DELETE", path, admin)
    other(c + "/grades", status=403)
    print("Co-teacher and transferred owner need their own current source permissions")


def invitation():
    teacher, student, second = map(identity, ["teacher", "student", "second"])
    group = soj(
        "POST",
        "/teaching/groups",
        teacher.exam,
        dict(name="invite", inviteOnly=True, **selection()),
        201,
    )
    path = f"/teaching/groups/{group['id']}/invitations"
    result = soj(
        "POST",
        path,
        teacher.exam,
        {"userId": state["student_id"], "validMinutes": 15},
        201,
    )
    token = {"token": result["token"]}
    soj("POST", "/exams/invitations/accept", second.exam, token, 403)
    soj("POST", "/exams/invitations/accept", student.exam, token)
    soj("POST", "/exams/invitations/accept", student.exam, token, 409)
    print(
        "Individual SOJ invitation checked against live Core, wrong subject and replay denied"
    )


def timetable():
    teacher, student, other = map(identity, ["teacher", "student", "second"])
    room = "/courses/" + str(state["course"])
    start = datetime.now(timezone.utc)
    due = start + timedelta(hours=1)
    one = teacher(
        room + "/activities",
        {
            "title": "schedule",
            "category": "work",
            "kind": "QUESTION",
            "publishAt": (start + timedelta(minutes=15)).isoformat(),
            "dueAt": due.isoformat(),
        },
    )["items"][0]
    assert one["state"] == "SCHEDULED"
    student(f"/activities/{one['id']}", status=403)
    assert any(i["id"] == one["id"] for i in teacher("/calendar")["items"])
    file = student("/files", {"name": "test.txt", "data": "QQ=="})["id"]
    task = teacher(
        room + "/activities",
        {
            "title": "late",
            "category": "work",
            "kind": "QUESTION",
            "publishAt": (start - timedelta(hours=1)).isoformat(),
            "dueAt": (start - timedelta(seconds=30)).isoformat(),
        },
    )["items"][0]
    a = f"/activities/{task['id']}"
    assert (
        student(a + "/submit", {"action": "SAVE", "body": "draft", "fileIds": [file]})[
            "status"
        ]
        == "DRAFT"
    )
    teacher(f"/files/{file}", status=403)
    assert student(
        a + "/submit", {"action": "SUBMIT", "body": "finished", "fileIds": [file]}
    )["late"]
    other(f"/files/{file}", status=403)
    other(a + f"/history?userId={state['student_id']}", status=403)
    assert len(teacher(a)["submissions"]) == 3
    targets = [teacher("/courses", {"title": "test-copy"})["id"] for _ in range(2)]
    multi = teacher(
        f"/courses/{targets[0]}/activities",
        {"kind": "MATERIAL", "title": "share", "courseIds": targets},
    )["items"]
    assert {x["courseId"] for x in multi} == set(targets)
    assert (
        teacher(f"/activities/{multi[0]['id']}/reuse", {"courseIds": [targets[1]]})[
            "items"
        ][0]["state"]
        == "DRAFT"
    )
    print(
        "Scheduling, late submission, file isolation, multiple courses and draft reuse OK"
    )


def result_perf():
    """Concurrent imports of the same already-confirmed SOJ version must be harmless."""
    from concurrent.futures import ThreadPoolExecutor
    from math import ceil

    aid = int(sql("scl", "SELECT max(activity_id) FROM exam_imports"))
    who = identity("teacher")
    path = f"/activities/{aid}/sync"
    initial = who(path, {})
    assert not initial["published"]

    def count():
        return int(
            sql(
                "scl",
                """SELECT coalesce(sum(calls),0) FROM pg_stat_statements s JOIN pg_roles r ON r.oid=s.userid
           WHERE r.rolname='scl' AND (s.query ILIKE 'SELECT %' OR s.query ILIKE 'INSERT INTO exam_imports%')""",
            )
        )

    def run(_):
        start = time.perf_counter()
        got = who(path, {})
        assert not got["changed"] and got["revision"] == initial["revision"]
        return 1000 * (time.perf_counter() - start)

    n = int(sys.argv[2])
    with ThreadPoolExecutor(max_workers=4) as pool:
        list(pool.map(run, range(10)))
        before = count()
        elapsed = sorted(pool.map(run, range(n)))
        calls = count() - before
    assert (
        sql(
            "scl",
            f"SELECT count(*) FROM exam_imports WHERE activity_id={aid} AND revision={initial['revision']}",
        )
        == "1"
    )
    print(
        f"result sync n={n} p50={elapsed[ceil(n * 0.5) - 1]:.2f} p95={elapsed[ceil(n * 0.95) - 1]:.2f} ms SELECT/INSERT={calls / n:.2f} duplicates=0 errors=0"
    )


if __name__ == "__main__":
    commands = {
        func.__name__: func
        for func in (
            setup,
            enable_tools,
            classroom,
            tools,
            exams,
            revoke,
            peer,
            invitation,
            timetable,
            seed,
            bench,
            result_perf,
        )
    }
    commands[sys.argv[1]]()
