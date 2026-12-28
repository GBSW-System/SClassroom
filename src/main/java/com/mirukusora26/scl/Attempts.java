package com.mirukusora26.scl;

import static com.mirukusora26.scl.Data.*;

import org.springframework.transaction.annotation.Transactional;
import org.springframework.web.bind.annotation.*;

import java.math.*;
import java.sql.Timestamp;
import java.time.Instant;
import java.util.*;

/** 제출 버전은 덮어쓰지 않는다. 같은 학생의 같은 과제만 트랜잭션 단위로 잠근다. */
@RestController
class Attempts {
    private final Data db;
    private final Actor actor;
    private final Lessons lessons;
    private final Files files;
    private final Exams exams;

    Attempts(Data db, Actor actor, Lessons lessons, Files files, Exams exams) {
        this.db = db;
        this.actor = actor;
        this.lessons = lessons;
        this.files = files;
        this.exams = exams;
    }

    private Map<String, Object> lock(long aid, long uid) {
        db.sql.queryForList("SELECT pg_advisory_xact_lock(hashtextextended(?,0))", aid + ":" + uid);
        return db
                .sql
                .queryForList(
                        "SELECT * FROM attempts WHERE activity_id=? AND user_id=? ORDER BY version"
                            + " DESC LIMIT 1",
                        aid,
                        uid)
                .stream()
                .findFirst()
                .orElse(map("version", 0, "status", "MISSING"));
    }

    private Map<String, Object> append(
            long aid,
            long uid,
            long version,
            String status,
            String body,
            List<?> answers,
            List<Map<String, Object>> attachments,
            List<?> marks,
            String feedback,
            BigDecimal score,
            Instant submitted,
            boolean late) {
        db.sql.update(
                """
                INSERT INTO attempts(activity_id,user_id,version,status,body,answers,files,marks,feedback,score,
                  submitted_at,late,actor_id) VALUES(?,?,?,?,?,?::jsonb,?::jsonb,?::jsonb,?,?,?,?,?)
                """,
                aid,
                uid,
                version,
                status,
                body,
                db.encode(answers),
                db.encode(attachments),
                db.encode(marks),
                feedback,
                score,
                submitted == null ? null : Timestamp.from(submitted),
                late,
                actor.user());
        if (Set.of("SUBMITTED", "RETURNED").contains(status))
            for (var file : attachments)
                db.sql.update(
                        "INSERT INTO submission_files VALUES(?,?,?,?)",
                        aid,
                        uid,
                        version,
                        id(file, "id"));
        return map(
                "userId", uid, "version", version, "status", status, "score", score, "late", late);
    }

    @Transactional
    @PostMapping("/activities/{aid}/submit")
    Map<String, Object> submit(@PathVariable long aid, @RequestBody Map<String, Object> body) {
        long uid = actor.student();
        var a = lessons.get(aid);
        allow(a.course().role().equals("STUDENT") && a.graded() && !a.exam());
        a.course().writable();
        String action = choice(required(body, "action", 16), "SAVE", "SUBMIT", "WITHDRAW");
        var last = lock(aid, uid);
        long version = number(last.get("version"));
        if (body.get("version") != null) current(number(body.get("version")) == version);
        if (action.equals("WITHDRAW")) {
            current(last.get("status").equals("SUBMITTED"));
            return append(
                    aid,
                    uid,
                    version + 1,
                    "WITHDRAWN",
                    (String) last.get("body"),
                    db.array(last.get("answers")),
                    db.rows(last.get("files")),
                    List.of(),
                    null,
                    null,
                    null,
                    false);
        }
        current(!last.get("status").equals("SUBMITTED"));
        boolean draft = action.equals("SAVE");
        String answer = text(body, "body", 50000);
        var attachments = files.names(files.owned(body));
        var answers = list(body, "answers", 100);
        var questions = list(a.content(), "questions", 100);
        check(
                draft || !answer.isBlank() || !answers.isEmpty() || !attachments.isEmpty(),
                "제출할 답변을 추가하세요.");
        check(answers.size() == questions.size(), "문항 수를 확인하세요.");
        int correct = 0;
        for (int i = 0; i < questions.size(); i++) {
            var q = obj(questions.get(i));
            long n = number(answers.get(i));
            check(n >= (draft ? -1 : 0) && n < list(q, "choices", 16).size(), "답변 번호를 확인하세요.");
            if (n == number(q.get("answer"))) correct++;
        }
        String status = draft ? "DRAFT" : "SUBMITTED";
        BigDecimal score = null;
        if (!questions.isEmpty() && !draft) {
            status = "RETURNED";
            score =
                    a.points()
                            .multiply(BigDecimal.valueOf(correct))
                            .divide(BigDecimal.valueOf(questions.size()), 2, RoundingMode.HALF_UP);
        }
        Instant submitted = draft ? null : Instant.now();
        return append(
                aid,
                uid,
                version + 1,
                status,
                answer,
                answers,
                attachments,
                List.of(),
                null,
                score,
                submitted,
                !draft && a.due() != null && submitted.isAfter(a.due()));
    }

    @Transactional
    @PostMapping("/activities/{aid}/return")
    Map<String, Object> evaluate(@PathVariable long aid, @RequestBody Map<String, Object> body) {
        var a = lessons.get(aid);
        a.course().teach();
        a.course().writable();
        long uid = id(body, "userId");
        allow(!a.exam() && a.targets(uid) && lessons.roster.students(a.course()).containsKey(uid));
        var last = lock(aid, uid);
        long version = id(body, "version");
        current(version == number(last.get("version")) && "SUBMITTED".equals(last.get("status")));
        var rubric = list(a.content(), "rubric", 50);
        var marks = list(body, "marks", 50);
        var score = body.get("score") == null ? null : amount(body.get("score"));
        if (!marks.isEmpty() || (!rubric.isEmpty() && score != null)) {
            check(marks.size() == rubric.size(), "평가 항목별 점수를 확인하세요.");
            BigDecimal sum = BigDecimal.ZERO;
            for (int i = 0; i < marks.size(); i++) {
                var value = amount(marks.get(i));
                check(
                        value.compareTo(amount(obj(rubric.get(i)).get("points"))) <= 0,
                        "배점을 초과했습니다.");
                sum = sum.add(value);
            }
            check(score == null || score.compareTo(sum) == 0, "평가 합계가 다릅니다.");
            score = sum;
        }
        check(score == null || score.compareTo(a.points()) <= 0, "총점보다 높은 점수입니다.");
        return append(
                aid,
                uid,
                version + 1,
                "RETURNED",
                (String) last.get("body"),
                db.array(last.get("answers")),
                db.rows(last.get("files")),
                marks,
                text(body, "feedback", 12000),
                score,
                time(last.get("submitted_at")),
                flag(last, "late"));
    }

    private Map<String, Object> view(Map<String, Object> row) {
        var item = pick(row, "version", "status", "late", "score", "feedback");
        item.put("userId", row.get("user_id"));
        if (row.containsKey("body")) {
            item.put("body", row.get("body"));
            item.put("submittedAt", time(row.get("submitted_at")));
            for (String key : List.of("answers", "files", "marks"))
                item.put(key, db.array(row.get(key)));
        }
        return item;
    }

    @GetMapping("/activities/{aid}/history")
    Map<String, Object> history(@PathVariable long aid, @RequestParam long userId) {
        var a = lessons.get(aid);
        boolean teacher = a.course().staff();
        allow(
                !a.exam()
                        && a.targets(userId)
                        && (teacher
                                ? lessons.roster.students(a.course()).containsKey(userId)
                                : actor.user() == userId));
        return map(
                "items",
                db
                        .sql
                        .queryForList(
                                """
                                SELECT * FROM attempts WHERE activity_id=? AND user_id=? AND (NOT ? OR status<>'DRAFT')
                                ORDER BY version DESC
                                """,
                                aid,
                                userId,
                                teacher)
                        .stream()
                        .map(this::view)
                        .toList());
    }

    /** 과제 수만큼 왕복하지 않도록 수업 단위로 최근 버전을 가져온다. 초안은 학생에게만 보인다. */
    Map<Long, Map<Long, Map<String, Object>>> recent(
            Course course, List<Lesson> activities, Set<Long> allowed, boolean detail) {
        Map<Long, Map<Long, Map<String, Object>>> result = new HashMap<>();
        List<Long> nativeIds = new ArrayList<>();
        for (var a : activities) {
            if (!a.graded()) continue;
            if (a.exam()) result.put(a.id(), exams.marks(a));
            else nativeIds.add(a.id());
        }
        if (nativeIds.isEmpty() || allowed.isEmpty()) return result;
        String fields = detail ? "*" : "activity_id,user_id,version,status,late,score";
        String query =
                "SELECT DISTINCT ON(activity_id,user_id) "
                        + fields
                        + " FROM attempts WHERE activity_id=ANY(?) AND user_id=ANY(?) ORDER BY"
                        + " activity_id,user_id,version DESC";
        // 피드백이 있는 최신 행에만 원문을 연결한다. 보호자에게는 원문을 읽지도 않는다.
        if (!detail && !course.guardian())
            query =
                    "SELECT r.*,f.feedback FROM ("
                            + query
                            + ") r LEFT JOIN attempts f ON f.activity_id=r.activity_id AND"
                            + " f.user_id=r.user_id AND f.version=r.version AND f.feedback IS NOT"
                            + " NULL";
        db.sql.query(
                query,
                (org.springframework.jdbc.core.RowCallbackHandler)
                        rs -> {
                            if (!course.role().equals("STUDENT")
                                    && "DRAFT".equals(rs.getString("status"))) return;
                            long uid = rs.getLong("user_id");
                            var item =
                                    map(
                                            "userId",
                                            uid,
                                            "version",
                                            rs.getLong("version"),
                                            "status",
                                            rs.getString("status"),
                                            "late",
                                            rs.getBoolean("late"),
                                            "score",
                                            rs.getBigDecimal("score"));
                            if (!course.guardian()) item.put("feedback", rs.getString("feedback"));
                            if (detail) {
                                item.put("body", rs.getString("body"));
                                item.put("submittedAt", time(rs.getTimestamp("submitted_at")));
                                for (String key : List.of("answers", "files", "marks"))
                                    item.put(key, db.array(rs.getString(key)));
                            }
                            result.computeIfAbsent(
                                            rs.getLong("activity_id"), ignored -> new HashMap<>())
                                    .put(uid, item);
                        },
                nativeIds.toArray(Long[]::new),
                allowed.toArray(Long[]::new));
        return result;
    }

    @Transactional
    @GetMapping("/activities/{aid}")
    Map<String, Object> detail(@PathVariable long aid) {
        var a = lessons.get(aid);
        var result = a.view();
        result.put("files", files.attachments(a));
        result.put(
                "comments",
                db.sql.queryForList(
                        """
                        SELECT id,user_id AS "userId",body,created_at AS "createdAt" FROM comments WHERE activity_id=? ORDER BY id
                        """,
                        aid));
        var submissions = new ArrayList<Map<String, Object>>();
        if (a.graded()) {
            var active =
                    a.course().staff()
                            ? lessons.roster.students(a.course())
                            : Map.of(actor.user(), "나");
            var marks =
                    recent(a.course(), List.of(a), active.keySet(), true)
                            .getOrDefault(a.id(), Map.of());
            if (a.course().staff()) {
                active.forEach(
                        (uid, name) -> {
                            if (a.targets(uid)) {
                                var item =
                                        marks.getOrDefault(
                                                uid, map("status", "MISSING", "userId", uid));
                                item.put("name", name);
                                submissions.add(item);
                            }
                        });
            } else if (marks.containsKey(actor.user())) {
                submissions.add(marks.get(actor.user()));
                result.putAll(pick(marks.get(actor.user()), "status", "score", "late", "feedback"));
            }
        }
        if (a.exam()) result.put("examUrl", exams.page());
        result.put("submissions", submissions);
        return result;
    }
}
