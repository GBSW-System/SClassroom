package com.mirukusora26.scl;

import static com.mirukusora26.scl.Data.*;

import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;
import org.springframework.web.bind.annotation.*;

import java.math.BigDecimal;
import java.security.*;
import java.time.LocalDate;
import java.util.*;

record Course(long id, String role, Map<String, Object> source) {
    boolean staff() {
        return role.equals("OWNER") || role.equals("TEACHER");
    }

    boolean guardian() {
        return role.equals("GUARDIAN");
    }

    void teach() {
        allow(staff());
    }

    void owner() {
        allow(role.equals("OWNER"));
    }

    void writable() {
        current(!flag(source, "archived"));
    }

    Map<String, Object> summary() {
        var row = pick(source, "id", "title", "description", "archived", "posting", "revision");
        row.put("role", role);
        return row;
    }
}

/** 1차로 수업에 대한 접근, 2차로 실제 공개 가능한 수강생 범위를 판정한다. */
@Service
class Roster {
    final Actor actor;
    final Data db;

    Roster(Actor actor, Data db) {
        this.actor = actor;
        this.db = db;
    }

    private List<Course> select(Long target, boolean lock) {
        long uid = actor.user();
        boolean teacher = actor.teaching();
        String[] mine = teacher ? new String[0] : actor.selections().toArray(String[]::new);
        String query =
                """
                SELECT c.*,p.selection_id AS manual,p.role AS direct,
                  CASE WHEN ? AND c.owner_id=? THEN 'OWNER'
                    WHEN ? AND p.role='TEACHER' THEN 'TEACHER'
                    WHEN NOT ? AND (p.role IS NULL OR p.role='STUDENT')
                      AND (c.selection_id=ANY(?) OR (p.role='STUDENT' AND
                        (p.selection_id IS NULL OR p.selection_id=ANY(?)))) THEN 'STUDENT'
                    WHEN NOT ? AND EXISTS (
                      SELECT 1 FROM guardians g JOIN verified_guardians v USING(student_id,user_id)
                      WHERE g.course_id=c.id AND g.user_id=? AND v.valid_until>now()
                    ) THEN 'GUARDIAN' END AS access
                FROM courses c LEFT JOIN participants p ON c.id=p.course_id AND p.user_id=?
                """;
        var args =
                new ArrayList<Object>(
                        Arrays.asList(
                                teacher, uid, teacher, teacher, mine, mine, teacher, uid, uid));
        if (target != null) {
            query += " WHERE c.id=?";
            args.add(target);
        }
        query += " ORDER BY c.id DESC";
        if (lock) query += " FOR UPDATE OF c";
        var result = new ArrayList<Course>();
        for (var row : db.sql.queryForList(query, args.toArray())) {
            String access = (String) row.get("access");
            if (access == null) continue;
            var c = new Course(id(row, "id"), access, row);
            if (access.equals("TEACHER") && !actor.appointed((String) row.get("manual"))) continue;
            if (c.guardian() && students(c).isEmpty()) continue;
            result.add(c);
        }
        return result;
    }

    List<Course> courses() {
        return select(null, false);
    }

    Course get(long cid) {
        return get(cid, false);
    }

    Course get(long cid, boolean lock) {
        var c = select(cid, lock).stream().findFirst().orElseThrow(Data::missing);
        if (c.staff()) actor.members((String) c.source().get("selection_id"));
        return c;
    }

    Map<Long, String> students(Course c) {
        allow(c.staff() || c.guardian());
        Map<Long, String> result =
                new LinkedHashMap<>(actor.members((String) c.source().get("selection_id")));
        for (var p : db.sql.queryForList("SELECT * FROM participants WHERE course_id=?", c.id())) {
            long uid = id(p, "user_id");
            if (!"STUDENT".equals(p.get("role"))) {
                result.remove(uid);
                continue;
            }
            String sel = (String) p.get("selection_id");
            if (sel == null) result.put(uid, (String) p.get("name"));
            else if (actor.members(sel).containsKey(uid))
                result.put(uid, actor.members(sel).get(uid));
        }
        result.remove(id(c.source(), "owner_id"));
        if (c.guardian())
            result.keySet()
                    .retainAll(
                            db.sql.queryForList(
                                    """
                                    SELECT student_id FROM guardians JOIN verified_guardians USING(student_id,user_id)
                                    WHERE user_id=? AND course_id=? AND valid_until>now()
                                    """,
                                    Long.class,
                                    actor.user(),
                                    c.id()));
        return result;
    }
}

@RestController
class Courses {
    private final Data db;
    private final Actor actor;
    private final Roster roster;
    private final SecureRandom random = new SecureRandom();

    Courses(Data db, Actor actor, Roster roster) {
        this.db = db;
        this.actor = actor;
        this.roster = roster;
    }

    @GetMapping("/courses")
    Map<String, Object> listCourses() {
        return map("items", roster.courses().stream().map(Course::summary).toList());
    }

    private long create(String title, String description, String selection) {
        return db.insert(
                "INSERT INTO courses(owner_id,title,description,selection_id) VALUES(?,?,?,?)"
                    + " RETURNING id",
                actor.teacher(),
                title,
                description,
                selection);
    }

    @PostMapping("/courses")
    @Transactional
    Map<String, Object> createCourse(@RequestBody Map<String, Object> body) {
        actor.teacher();
        String title = required(body, "title", 160), description = text(body, "description", 5000);
        var groups = ids(body, "groupIds", 100);
        var users = ids(body, "userIds", 500);
        var except = ids(body, "excludeUserIds", 500);
        String mode =
                choice(
                        text(body, "mode", 16).isEmpty() ? "SNAPSHOT" : text(body, "mode", 16),
                        "SNAPSHOT",
                        "SYNC");
        String selection = null;
        if (!groups.isEmpty() || !users.isEmpty()) {
            var page =
                    actor.directory(
                            "selections/resolve",
                            map(
                                    "mode",
                                    mode,
                                    "groupIds",
                                    groups,
                                    "userIds",
                                    users,
                                    "excludeUserIds",
                                    except,
                                    "limit",
                                    1));
            selection = required(page, "selectionId", 128);
        } else check(except.isEmpty(), "제외할 원본 명단을 지정하세요.");
        long cid = create(title, description, selection);
        // 명시적으로 제외된 학생은 초대 링크로도 다시 들어올 수 없다.
        if (!except.isEmpty())
            db.sql.update(
                    """
                    INSERT INTO participants(course_id,user_id,name,role)
                    SELECT ?,uid,'','EXCLUDED' FROM unnest(?::bigint[]) uid
                    """,
                    cid,
                    except.toArray(Long[]::new));
        return roster.get(cid).summary();
    }

    @GetMapping("/courses/{cid}")
    Map<String, Object> detail(@PathVariable long cid) {
        Course c = roster.get(cid);
        var response = c.summary();
        if (c.guardian()) return response;
        var members = new ArrayList<Map<String, Object>>();
        var groups = new ArrayList<Map<String, Object>>();
        var periods = new ArrayList<Map<String, Object>>();
        var topics = new ArrayList<Map<String, Object>>();
        var active = c.staff() ? roster.students(c) : Map.<Long, String>of();
        if (c.staff()) {
            members.add(
                    map("userId", c.source().get("owner_id"), "name", "개설 교사", "role", "OWNER"));
            for (var p :
                    db.sql.queryForList(
                            "SELECT * FROM participants WHERE course_id=? AND role='TEACHER'",
                            cid)) {
                if (!c.role().equals("OWNER") && id(p, "user_id") == actor.user()) {
                    members.add(
                            map("userId", actor.user(), "name", p.get("name"), "role", "TEACHER"));
                    continue;
                }
                long uid = id(p, "user_id");
                var names = actor.members((String) p.get("selection_id"));
                if (names.containsKey(uid))
                    members.add(map("userId", uid, "name", names.get(uid), "role", "TEACHER"));
            }
            active.forEach(
                    (uid, name) ->
                            members.add(map("userId", uid, "name", name, "role", "STUDENT")));
            response.put(
                    "guardians",
                    db.sql.queryForList(
                            """
                            SELECT student_id AS "studentId",user_id AS "userId",v.name FROM guardians g
                            JOIN verified_guardians v USING(student_id,user_id)
                            WHERE g.course_id=? AND valid_until>now() AND student_id=ANY(?)
                            """,
                            cid,
                            active.keySet().toArray(Long[]::new)));
        }
        for (var row :
                db.sql.queryForList(
                        "SELECT *,array_to_json(user_ids)::text AS ids FROM sections WHERE"
                            + " course_id=? ORDER BY id",
                        cid)) {
            var item = pick(row, "id", "name");
            switch ((String) row.get("kind")) {
                case "PERIOD" -> {
                    item.put("startDate", row.get("start_date").toString());
                    item.put("endDate", row.get("end_date").toString());
                    periods.add(item);
                }
                case "TOPIC" -> topics.add(item);
                case "GROUP" -> {
                    if (c.staff()) {
                        item.put(
                                "userIds",
                                db.array(row.get("ids")).stream()
                                        .map(Data::id)
                                        .filter(active::containsKey)
                                        .toList());
                        groups.add(item);
                    }
                }
            }
        }
        response.putAll(
                map(
                        "members",
                        members,
                        "groups",
                        groups,
                        "periods",
                        periods,
                        "topics",
                        topics,
                        "weights",
                        db.object(c.source().get("weights"))));
        return response;
    }

    @Transactional
    @PostMapping("/courses/{cid}/manage")
    Map<String, Object> manage(@PathVariable long cid, @RequestBody Map<String, Object> body) {
        var c = roster.get(cid, true);
        c.teach();
        String action = required(body, "action", 32);
        if (!Set.of("GROUP", "TOPIC", "PERIOD", "COPY").contains(action)) c.owner();
        if (!Set.of("RESTORE", "COPY", "REMOVE", "REVOKE_GUARDIAN").contains(action)) c.writable();
        if (body.containsKey("revision"))
            current(id(body, "revision") == id(c.source(), "revision"));
        switch (action) {
            case "ARCHIVE", "RESTORE" -> {
                db.sql.update(
                        "UPDATE courses SET archived=? WHERE id=?", action.equals("ARCHIVE"), cid);
                db.sql.update("DELETE FROM invites WHERE course_id=?", cid);
            }
            case "TRANSFER" -> {
                long uid = id(body, "userId");
                var p =
                        db.one(
                                "SELECT * FROM participants WHERE course_id=? AND user_id=? AND"
                                    + " role='TEACHER'",
                                cid,
                                uid);
                allow(actor.members((String) p.get("selection_id")).containsKey(uid));
                db.sql.update("UPDATE courses SET owner_id=? WHERE id=?", uid, cid);
                db.sql.update("DELETE FROM participants WHERE course_id=? AND user_id=?", cid, uid);
                db.sql.update("DELETE FROM invites WHERE course_id=?", cid);
            }
            case "ADD_TEACHER", "ADD_STUDENT", "REMOVE" -> {
                long uid = id(body, "userId");
                check(uid != id(c.source(), "owner_id"), "소유자는 별도로 이전하세요.");
                if (action.equals("REMOVE")) {
                    participant(cid, uid, "", "EXCLUDED", null);
                    db.sql.update(
                            "DELETE FROM guardians WHERE course_id=? AND (student_id=? OR"
                                + " user_id=?)",
                            cid,
                            uid,
                            uid);
                } else {
                    var page =
                            actor.directory(
                                    "selections/resolve",
                                    map("mode", "SNAPSHOT", "userIds", List.of(uid)));
                    String key = required(page, "selectionId", 128);
                    var names = actor.members(key);
                    allow(names.containsKey(uid));
                    participant(
                            cid,
                            uid,
                            names.get(uid),
                            action.equals("ADD_TEACHER") ? "TEACHER" : "STUDENT",
                            key);
                }
            }
            case "GUARDIAN", "REVOKE_GUARDIAN" -> {
                long student = id(body, "studentId"), guardian = id(body, "userId");
                if (action.equals("GUARDIAN")) {
                    allow(roster.students(c).containsKey(student));
                    allow(
                            db.sql.update(
                                            """
                                            INSERT INTO guardians(course_id,student_id,user_id,name)
                                            SELECT ?,student_id,user_id,name FROM verified_guardians
                                            WHERE student_id=? AND user_id=? AND valid_until>now()
                                            ON CONFLICT DO NOTHING
                                            """,
                                            cid,
                                            student,
                                            guardian)
                                    == 1);
                } else
                    db.sql.update(
                            "DELETE FROM guardians WHERE course_id=? AND student_id=? AND"
                                + " user_id=?",
                            cid,
                            student,
                            guardian);
            }
            case "SETTINGS" -> {
                var weights =
                        obj(body.getOrDefault("weights", db.object(c.source().get("weights"))));
                check(
                        weights.size() <= 50
                                && weights.keySet().stream()
                                        .allMatch(k -> !k.isBlank() && k.length() <= 60),
                        "분류를 확인하세요.");
                var total =
                        weights.values().stream()
                                .map(Data::amount)
                                .reduce(BigDecimal.ZERO, BigDecimal::add);
                check(
                        weights.isEmpty() || total.compareTo(BigDecimal.valueOf(100)) == 0,
                        "가중치의 합은 100이어야 합니다.");
                db.sql.update(
                        "UPDATE courses SET title=?,description=?,posting=?,weights=?::jsonb WHERE"
                            + " id=?",
                        body.containsKey("title")
                                ? required(body, "title", 160)
                                : c.source().get("title"),
                        body.containsKey("description")
                                ? text(body, "description", 5000)
                                : c.source().get("description"),
                        body.containsKey("posting")
                                ? choice(required(body, "posting", 16), "ALL", "TEACHERS")
                                : c.source().get("posting"),
                        db.encode(weights),
                        cid);
            }
            case "TOPIC", "PERIOD", "GROUP" -> {
                var users = ids(body, "userIds", 500);
                if (action.equals("GROUP")) allow(roster.students(c).keySet().containsAll(users));
                else check(users.isEmpty(), "소그룹에만 명단을 지정할 수 있습니다.");
                boolean period = action.equals("PERIOD");
                var start = period ? LocalDate.parse(required(body, "startDate", 10)) : null;
                var end = period ? LocalDate.parse(required(body, "endDate", 10)) : null;
                check(!period || !end.isBefore(start), "평가기간을 확인하세요.");
                db.sql.update(
                        "INSERT INTO sections(course_id,kind,name,user_ids,start_date,end_date)"
                            + " VALUES(?,?,?,?,?,?)",
                        cid,
                        action,
                        required(body, "name", 120),
                        users.toArray(Long[]::new),
                        start,
                        end);
            }
            case "COPY", "TEMPLATE" -> {
                // 공유 가능한 교사 자료만 복제한다. 학생 게시물, 개인 배정, 성적, 파일과 시험 연결은 제외한다.
                var lessons =
                        db.sql.queryForList(
                                """
                                SELECT kind,title,points, (content-'topicId'-'periodId'-'fileIds'-'groupIds'-'userIds')::text AS content
                                FROM activities WHERE course_id=? AND author_id=? AND all_students AND exam_id IS NULL ORDER BY id
                                """,
                                cid,
                                actor.teacher());
                String title =
                        body.containsKey("title")
                                ? required(body, "title", 160)
                                : c.source().get("title") + " 사본";
                String description = c.source().get("description").toString();
                if (action.equals("COPY")) return copy(title, description, lessons);
                return map(
                        "id",
                        db.insert(
                                """
                                INSERT INTO templates(owner_id,title,description,lessons) VALUES(?,?,?,?::jsonb) RETURNING id
                                """,
                                actor.teacher(),
                                title,
                                description,
                                db.encode(lessons)));
            }
            default -> throw new IllegalArgumentException();
        }
        db.sql.update("UPDATE courses SET revision=revision+1 WHERE id=?", cid);
        return map("id", cid, "revision", id(c.source(), "revision") + 1);
    }

    private void participant(long cid, long uid, String name, String role, String selection) {
        db.sql.update(
                """
                INSERT INTO participants(course_id,user_id,name,role,selection_id) VALUES(?,?,?,?,?)
                ON CONFLICT(course_id,user_id) DO UPDATE SET role=excluded.role,name=excluded.name,selection_id=excluded.selection_id
                """,
                cid,
                uid,
                name,
                role,
                selection);
    }

    private Map<String, Object> copy(
            String title, String description, List<Map<String, Object>> lessons) {
        long cid = create(title, description, null);
        for (var lesson : lessons)
            db.sql.update(
                    """
                    INSERT INTO activities(course_id,author_id,kind,title,points,content,draft,publish_at,all_students)
                    VALUES(?,?,?,?,?,?::jsonb,true,now(),true)
                    """,
                    cid,
                    actor.teacher(),
                    lesson.get("kind"),
                    lesson.get("title"),
                    lesson.get("points"),
                    lesson.get("content"));
        return roster.get(cid).summary();
    }

    @GetMapping("/templates")
    Map<String, Object> templates() {
        actor.teacher();
        return map(
                "items",
                db.sql.queryForList(
                        "SELECT id,title,owner_id=? AS own FROM templates WHERE active ORDER BY id"
                            + " DESC",
                        actor.teacher()));
    }

    @Transactional
    @PostMapping("/templates/{tid}/use")
    Map<String, Object> use(@PathVariable long tid, @RequestBody Map<String, Object> body) {
        actor.teacher();
        var t = db.one("SELECT * FROM templates WHERE id=? AND active", tid);
        return copy(
                body.containsKey("title")
                        ? required(body, "title", 160)
                        : t.get("title").toString(),
                (String) t.get("description"),
                db.rows(t.get("lessons")));
    }

    @DeleteMapping("/templates/{tid}")
    void unshare(@PathVariable long tid) {
        allow(
                db.sql.update(
                                "UPDATE templates SET active=false WHERE id=? AND owner_id=?",
                                tid,
                                actor.teacher())
                        == 1);
    }

    private static byte[] digest(String code) {
        try {
            return MessageDigest.getInstance("SHA-256")
                    .digest(code.getBytes(java.nio.charset.StandardCharsets.UTF_8));
        } catch (NoSuchAlgorithmException e) {
            throw new IllegalStateException(e);
        }
    }

    @Transactional
    @PostMapping("/courses/{cid}/invites")
    Map<String, Object> invite(@PathVariable long cid, @RequestBody Map<String, Object> body) {
        var c = roster.get(cid, true);
        c.teach();
        c.writable();
        long hours = id(body.getOrDefault("hours", 24));
        check(hours <= 168, "초대 유효 기간은 최대 7일입니다.");
        byte[] bytes = new byte[18];
        random.nextBytes(bytes);
        String code = Base64.getUrlEncoder().withoutPadding().encodeToString(bytes);
        db.sql.update("DELETE FROM invites WHERE course_id=?", cid);
        db.sql.update(
                "INSERT INTO invites VALUES(?,?,now()+?*interval '1 hour')",
                digest(code),
                cid,
                hours);
        return map("code", code);
    }

    @Transactional
    @PostMapping("/join")
    Map<String, Object> join(@RequestBody Map<String, Object> body) {
        long uid = actor.student();
        var row =
                db.one(
                        """
                        SELECT c.id,c.title FROM courses c JOIN invites i ON i.course_id=c.id
                        WHERE digest=? AND expires_at>clock_timestamp() AND NOT c.archived FOR UPDATE OF c,i
                        """,
                        digest(required(body, "code", 128)));
        long cid = id(row, "id");
        current(
                db.sql.update(
                                """
                                INSERT INTO participants(course_id,user_id,name,role) VALUES(?,?,?,'STUDENT')
                                ON CONFLICT DO NOTHING
                                """,
                                cid,
                                uid,
                                "학생 " + uid)
                        == 1);
        return row;
    }
}
