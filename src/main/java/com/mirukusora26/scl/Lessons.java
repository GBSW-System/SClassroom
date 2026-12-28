package com.mirukusora26.scl;

import static com.mirukusora26.scl.Data.*;

import org.springframework.stereotype.Component;
import org.springframework.transaction.annotation.Transactional;
import org.springframework.web.bind.annotation.*;

import java.math.*;
import java.net.URI;
import java.sql.Timestamp;
import java.time.Instant;
import java.util.*;

record Lesson(
        long id,
        Course course,
        Map<String, Object> row,
        Map<String, Object> content,
        Set<Long> audience) {
    boolean all() {
        return flag(row, "all_students");
    }

    boolean targets(long uid) {
        return all() || audience.contains(uid);
    }

    boolean exam() {
        return row.get("exam_id") != null;
    }

    boolean graded() {
        return !Set.of("ANNOUNCEMENT", "MATERIAL").contains(row.get("kind"));
    }

    String state() {
        return flag(row, "draft")
                ? "DRAFT"
                : time(row.get("publish_at")).isAfter(Instant.now()) ? "SCHEDULED" : "PUBLISHED";
    }

    boolean visible(long uid) {
        return targets(uid) && state().equals("PUBLISHED");
    }

    BigDecimal points() {
        return amount(row.get("points"));
    }

    Instant due() {
        return time(row.get("due_at"));
    }

    Map<String, Object> view() {
        var out = pick(row, "id", "kind", "title", "points", "revision", "draft");
        out.putAll(content);
        if (course.staff()) out.put("authorId", row.get("author_id"));
        out.putAll(
                map(
                        "courseId",
                        course.id(),
                        "publishAt",
                        time(row.get("publish_at")),
                        "dueAt",
                        due(),
                        "state",
                        state()));
        if (exam()) out.put("examId", row.get("exam_id"));
        if (!course.staff()) {
            out.remove("userIds");
            out.remove("groupIds");
            out.remove("fileIds");
            out.put(
                    "questions",
                    list(content, "questions", 100).stream()
                            .map(q -> pick(obj(q), "prompt", "choices"))
                            .toList());
        }
        return out;
    }
}

@Component
class Lessons {
    final Roster roster;
    final Data db;
    final Actor actor;

    Lessons(Roster roster, Data db, Actor actor) {
        this.roster = roster;
        this.db = db;
        this.actor = actor;
    }

    static final String SELECT =
            "SELECT a.*,array_to_json(audience)::text AS targets FROM activities a ";

    private Lesson parse(Course course, Map<String, Object> row) {
        Set<Long> targets = new HashSet<>();
        for (var v : db.array(row.get("targets"))) targets.add(id(v));
        return new Lesson(id(row, "id"), course, row, db.object(row.get("content")), targets);
    }

    Lesson get(long aid) {
        var row = db.one(SELECT + "WHERE a.id=?", aid);
        var c = roster.get(id(row, "course_id"));
        var lesson = parse(c, row);
        allow(!c.guardian() && (c.staff() || lesson.visible(actor.user())));
        return lesson;
    }

    List<Lesson> list(Course c) {
        return db
                .sql
                .queryForList(
                        SELECT + "WHERE a.course_id=? ORDER BY publish_at DESC,id DESC", c.id())
                .stream()
                .map(row -> parse(c, row))
                .filter(
                        a ->
                                c.staff()
                                        || (c.guardian()
                                                ? a.state().equals("PUBLISHED")
                                                : a.visible(actor.user())))
                .toList();
    }
}

@RestController
class Publishing {
    private final Data db;
    private final Actor actor;
    private final Roster roster;
    private final Lessons lessons;
    private final Exams exams;
    private final Files files;

    Publishing(Data db, Actor actor, Roster roster, Lessons lessons, Exams exams, Files files) {
        this.db = db;
        this.actor = actor;
        this.roster = roster;
        this.lessons = lessons;
        this.exams = exams;
        this.files = files;
    }

    private Map<String, Object> content(
            Course c, Map<String, Object> body, BigDecimal points, String kind) {
        var out =
                map(
                        "body",
                        text(body, "body", 50000),
                        "category",
                        text(body, "category", 60),
                        "perStudentCopy",
                        flag(body, "perStudentCopy"));
        var weights = db.object(c.source().get("weights"));
        if (!weights.isEmpty() && !Set.of("ANNOUNCEMENT", "MATERIAL", "PRACTICE").contains(kind))
            check(weights.containsKey(out.get("category")), "평가 분류를 선택하세요.");
        for (String key : List.of("topicId", "periodId")) {
            if (body.get(key) == null) continue;
            long sid = id(body, key);
            db.one(
                    "SELECT id FROM sections WHERE id=? AND course_id=? AND kind=?",
                    sid,
                    c.id(),
                    key.equals("topicId") ? "TOPIC" : "PERIOD");
            out.put(key, sid);
        }
        var links = list(body, "links", 16);
        for (Object link : links) {
            check(link instanceof String && link.toString().length() < 2048, "링크가 올바르지 않습니다.");
            var uri = URI.create(link.toString());
            check(
                    "https".equals(uri.getScheme())
                            && uri.getHost() != null
                            && uri.getUserInfo() == null,
                    "HTTPS 링크가 필요합니다.");
        }
        out.put("links", links);
        var questions = new ArrayList<Map<String, Object>>();
        for (Object item : list(body, "questions", 100)) {
            var q = obj(item);
            var choices = list(q, "choices", 16);
            long answer = number(q.get("answer"));
            check(
                    choices.size() >= 2
                            && choices.stream()
                                    .allMatch(
                                            v ->
                                                    v instanceof String s
                                                            && !s.isBlank()
                                                            && s.length() <= 1000)
                            && answer >= 0
                            && answer < choices.size(),
                    "문항의 선택지와 정답을 확인하세요.");
            questions.add(
                    map(
                            "prompt",
                            required(q, "prompt", 4000),
                            "choices",
                            choices,
                            "answer",
                            answer));
        }
        check(
                Set.of("QUIZ", "PRACTICE").contains(kind) == !questions.isEmpty(),
                "퀴즈와 연습에만 문항을 지정하세요.");
        out.put("questions", questions);
        var rubric = new ArrayList<Map<String, Object>>();
        var sum = BigDecimal.ZERO;
        for (Object item : list(body, "rubric", 50)) {
            var r = obj(item);
            var score = amount(r.get("points"));
            rubric.add(map("label", required(r, "label", 256), "points", score));
            sum = sum.add(score);
        }
        check(
                rubric.isEmpty()
                        || (Set.of("ASSIGNMENT", "QUESTION").contains(kind)
                                && sum.compareTo(points) == 0),
                "평가 기준 배점의 합과 총점을 확인하세요.");
        out.put("rubric", rubric);
        return out;
    }

    @Transactional
    @PostMapping("/courses/{cid}/activities")
    Map<String, Object> post(@PathVariable long cid, @RequestBody Map<String, Object> body) {
        var courses = new TreeSet<>(ids(body, "courseIds", 20));
        courses.add(cid);
        if (courses.size() > 1) {
            actor.teacher();
            check(
                    !body.containsKey("examId")
                            && ids(body, "groupIds", 100).isEmpty()
                            && ids(body, "userIds", 500).isEmpty(),
                    "개별 대상과 시험은 한 수업에 배정하세요.");
        }
        var result = new ArrayList<Map<String, Object>>();
        for (long target : courses) {
            var copy = new LinkedHashMap<>(body);
            if (target != cid) {
                copy.remove("topicId");
                copy.remove("periodId");
            }
            result.add(publish(roster.get(target, true), copy));
        }
        return map("items", result);
    }

    private Map<String, Object> publish(Course c, Map<String, Object> body) {
        c.writable();
        String kind =
                choice(
                        required(body, "kind", 16),
                        "ANNOUNCEMENT",
                        "MATERIAL",
                        "ASSIGNMENT",
                        "QUIZ",
                        "QUESTION",
                        "PRACTICE",
                        "EXAM");
        var users = ids(body, "userIds", 500);
        var groups = ids(body, "groupIds", 100);
        boolean all = users.isEmpty() && groups.isEmpty();
        boolean draft = flag(body, "draft");
        boolean exam = kind.equals("EXAM");
        if (!c.staff())
            allow(
                    !c.guardian()
                            && kind.equals("ANNOUNCEMENT")
                            && all
                            && !draft
                            && body.get("publishAt") == null
                            && "ALL".equals(c.source().get("posting"))
                            && !flag(body, "perStudentCopy"));
        var targets = new TreeSet<>(users);
        if (!all || exam) {
            var active = roster.students(c).keySet();
            check(active.containsAll(users), "수강 중인 학생만 지정할 수 있습니다.");
            var groupRows =
                    db.sql.queryForList(
                            """
                            SELECT array_to_json(user_ids)::text AS ids FROM sections
                            WHERE course_id=? AND id=ANY(?) AND kind='GROUP'
                            """,
                            c.id(),
                            groups.toArray(Long[]::new));
            check(groupRows.size() == groups.size(), "해당 수업의 소그룹을 선택하세요.");
            for (var group : groupRows)
                for (Object uid : db.array(group.get("ids")))
                    if (active.contains(id(uid))) targets.add(id(uid));
            // 명시적 부분 배정은 절대로 전체로 바꾸지 않는다. 시험은 연동 시점 명단으로 고정한다.
            if (all && exam) {
                targets.addAll(active);
                all = false;
            }
            check(!targets.isEmpty(), "배정 가능한 대상이 없습니다.");
        }
        String title = required(body, "title", 256);
        var points = amount(body.getOrDefault("points", 100));
        Instant start = time(body.get("publishAt")), due = time(body.get("dueAt"));
        Map<String, Object> book = null;
        Long examId = null;
        if (exam) {
            examId = id(body, "examId");
            book = exams.book(examId, targets);
            Instant from = time(book.get("startsAt")), until = time(book.get("endsAt"));
            check(
                    (start == null || start.equals(from)) && (due == null || due.equals(until)),
                    "시험 기간과 일치해야 합니다.");
            start = from;
            due = until;
            points = amount(book.get("totalPoints"));
        }
        if (start == null) start = Instant.now();
        check(due == null || due.isAfter(start), "마감은 게시 시각 이후여야 합니다.");
        var data = content(c, body, points, kind);
        data.put("userIds", users);
        data.put("groupIds", groups);
        var attached = files.owned(body);
        data.put("fileIds", attached);
        long aid =
                db.insert(
                        """
                        INSERT INTO activities(course_id,author_id,kind,title,content,draft,publish_at,due_at,points,
                            audience,exam_id,all_students)
                        VALUES (?,?,?,?,?::jsonb,?,?,?,?,?,?,?) RETURNING id
                        """,
                        c.id(),
                        actor.user(),
                        kind,
                        title,
                        db.encode(data),
                        draft,
                        Timestamp.from(start),
                        due == null ? null : Timestamp.from(due),
                        points,
                        targets.toArray(Long[]::new),
                        examId,
                        all);
        for (long fid : attached) db.sql.update("INSERT INTO activity_files VALUES(?,?)", aid, fid);
        if (exam) exams.save(aid, book);
        return lessons.get(aid).view();
    }

    @Transactional
    @PostMapping("/activities/{aid}/publish")
    Map<String, Object> activate(@PathVariable long aid) {
        var a = lessons.get(aid);
        a.course().teach();
        a.course().writable();
        current(
                db.sql.update(
                                """
                                UPDATE activities SET draft=false,revision=revision+1,
                                publish_at=CASE WHEN exam_id IS NULL THEN clock_timestamp() ELSE publish_at END
                                WHERE id=? AND draft AND (due_at IS NULL OR due_at>clock_timestamp())
                                """,
                                aid)
                        == 1);
        return lessons.get(aid).view();
    }

    @Transactional
    @PostMapping("/activities/{aid}/reuse")
    Map<String, Object> reuse(@PathVariable long aid, @RequestBody Map<String, Object> body) {
        var a = lessons.get(aid);
        a.course().teach();
        allow(!a.exam() && id(a.row(), "author_id") == actor.teacher());
        var data =
                pick(
                        a.content(),
                        "body",
                        "links",
                        "questions",
                        "rubric",
                        "category",
                        "fileIds",
                        "perStudentCopy");
        data.putAll(
                map(
                        "kind",
                        a.row().get("kind"),
                        "title",
                        body.getOrDefault("title", a.row().get("title")),
                        "points",
                        a.points(),
                        "draft",
                        true));
        var courses = ids(body, "courseIds", 20);
        if (courses.isEmpty()) courses = List.of(a.course().id());
        if (!a.all()) {
            check(courses.equals(List.of(a.course().id())), "개별 배정은 같은 수업에서만 재사용할 수 있습니다.");
            var active = roster.students(a.course());
            var audience = a.audience().stream().filter(active::containsKey).toList();
            check(!audience.isEmpty(), "배정 가능한 대상이 없습니다.");
            data.put("userIds", audience);
        }
        var items = new ArrayList<Map<String, Object>>();
        for (long cid : new TreeSet<>(courses)) items.add(publish(roster.get(cid, true), data));
        return map("items", items);
    }

    @PostMapping("/activities/{aid}/comments")
    @Transactional
    Map<String, Object> comment(@PathVariable long aid, @RequestBody Map<String, Object> body) {
        var a = lessons.get(aid);
        a.course().writable();
        allow(
                a.state().equals("PUBLISHED")
                        && (a.course().staff()
                                || "ALL".equals(a.course().source().get("posting"))));
        return map(
                "id",
                db.insert(
                        "INSERT INTO comments(activity_id,user_id,body) VALUES(?,?,?) RETURNING id",
                        aid,
                        actor.user(),
                        required(body, "body", 4000)));
    }
}
