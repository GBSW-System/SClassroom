package com.mirukusora26.scl;

import static com.mirukusora26.scl.Data.*;

import org.springframework.http.*;
import org.springframework.web.bind.annotation.*;

import java.math.*;
import java.nio.charset.StandardCharsets;
import java.util.*;

@RestController
class Gradebook {
    private final Roster roster;
    private final Attempts attempts;
    private final Actor actor;
    private final Lessons lessons;
    private final Data db;

    Gradebook(
            Roster roster, Attempts attempts, Actor actor, Lessons lessons, Data db, Exams exams) {
        this.roster = roster;
        this.attempts = attempts;
        this.actor = actor;
        this.lessons = lessons;
        this.db = db;
        this.exams = exams;
    }

    /** 같은 분류에서는 총점 대비 득점 비율을 쓰고, 미평가 분류의 가중치는 분모에서 제외한다. */
    static BigDecimal average(List<Map<String, Object>> grades, Map<String, Object> weights) {
        Map<String, BigDecimal[]> totals = new HashMap<>();
        for (var g : grades) {
            if (g.get("score") == null || amount(g.get("maxPoints")).signum() == 0) continue;
            String key = weights.isEmpty() ? "" : (String) g.get("category");
            var bucket =
                    totals.computeIfAbsent(
                            key, k -> new BigDecimal[] {BigDecimal.ZERO, BigDecimal.ZERO});
            bucket[0] = bucket[0].add(amount(g.get("score")));
            bucket[1] = bucket[1].add(amount(g.get("maxPoints")));
        }
        var sum = BigDecimal.ZERO;
        var denominator = BigDecimal.ZERO;
        for (var entry : totals.entrySet()) {
            var weight =
                    weights.isEmpty()
                            ? BigDecimal.ONE
                            : amount(weights.getOrDefault(entry.getKey(), 0));
            var pair = entry.getValue();
            sum = sum.add(pair[0].multiply(weight).divide(pair[1], 12, RoundingMode.HALF_UP));
            denominator = denominator.add(weight);
        }
        return denominator.signum() == 0
                ? null
                : sum.movePointRight(2).divide(denominator, 2, RoundingMode.HALF_UP);
    }

    private List<Map<String, Object>> report(Course c, Long period) {
        var users = c.role().equals("STUDENT") ? Map.of(actor.user(), "나") : roster.students(c);
        var weights = db.object(c.source().get("weights"));
        Map<Long, List<Map<String, Object>>> perStudent = new LinkedHashMap<>();
        for (long uid : users.keySet()) perStudent.put(uid, new ArrayList<>());
        var all = lessons.list(c);
        var recent = attempts.recent(c, all, users.keySet(), false);
        for (var a : all) {
            if (!a.graded()
                    || !a.state().equals("PUBLISHED")
                    || "PRACTICE".equals(a.row().get("kind"))) continue;
            if (period != null
                    && (a.content().get("periodId") == null
                            || id(a.content(), "periodId") != period)) continue;
            if (a.exam()
                    && (c.guardian() || (c.staff() && id(a.row(), "author_id") != actor.user())))
                continue;
            var marks = recent.getOrDefault(a.id(), Map.of());
            for (long uid : users.keySet()) {
                if (!a.targets(uid)) continue;
                var item =
                        map(
                                "activityId",
                                a.id(),
                                "title",
                                a.row().get("title"),
                                "maxPoints",
                                a.points(),
                                "category",
                                a.content().get("category"),
                                "status",
                                "MISSING",
                                "late",
                                false,
                                "score",
                                null);
                var mark = marks.get(uid);
                if (mark != null) {
                    item.putAll(pick(mark, "score", "status", "late"));
                    if (!c.guardian()) item.put("feedback", mark.get("feedback"));
                } else if (a.exam() && !c.staff()) item.put("status", "UNPUBLISHED");
                perStudent.get(uid).add(item);
            }
        }
        List<Map<String, Object>> result = new ArrayList<>();
        perStudent.forEach(
                (uid, grades) -> {
                    int submitted = 0, late = 0, missing = 0;
                    for (var entry : grades) {
                        if (Set.of("SUBMITTED", "RETURNED").contains(entry.get("status")))
                            submitted++;
                        else if (!"UNPUBLISHED".equals(entry.get("status"))) missing++;
                        if (flag(entry, "late")) late++;
                    }
                    result.add(
                            map(
                                    "userId",
                                    uid,
                                    "name",
                                    users.get(uid),
                                    "average",
                                    average(grades, weights),
                                    "submitted",
                                    submitted,
                                    "missing",
                                    missing,
                                    "late",
                                    late,
                                    "grades",
                                    grades));
                });
        return result;
    }

    @GetMapping("/courses/{cid}/grades")
    Map<String, Object> grades(
            @PathVariable long cid, @RequestParam(required = false) Long periodId) {
        return map("items", report(roster.get(cid), periodId));
    }

    static String cell(Object value) {
        String s = Objects.toString(value, "").replaceAll("[\\r\\n\\t]", " ");
        if (s.stripLeading().matches("^[=+@-].*")) s = "'" + s;
        return "\"" + s.replace("\"", "\"\"") + "\"";
    }

    @GetMapping("/courses/{cid}/grades.csv")
    ResponseEntity<byte[]> csv(
            @PathVariable long cid, @RequestParam(required = false) Long periodId) {
        var c = roster.get(cid);
        c.teach();
        var output = new StringBuilder("\uFEFF사용자 ID,이름,평균,활동 ID,활동,상태,점수,총점,지각\r\n");
        for (var row : report(c, periodId)) {
            for (Object grade : list(row, "grades", Integer.MAX_VALUE)) {
                var item = obj(grade);
                var entries =
                        Arrays.asList(
                                row.get("userId"),
                                row.get("name"),
                                row.get("average"),
                                item.get("activityId"),
                                item.get("title"),
                                item.get("status"),
                                item.get("score"),
                                item.get("maxPoints"),
                                item.get("late"));
                output.append(String.join(",", entries.stream().map(Gradebook::cell).toList()))
                        .append("\r\n");
            }
        }
        return ResponseEntity.ok()
                .contentType(MediaType.parseMediaType("text/csv;charset=UTF-8"))
                .header("Content-Disposition", "attachment; filename=grades-" + cid + ".csv")
                .body(output.toString().getBytes(StandardCharsets.UTF_8));
    }

    private List<Map<String, Object>> activities(Course c) {
        allow(!c.guardian());
        var result = new ArrayList<Map<String, Object>>();
        var all = lessons.list(c);
        var recent =
                c.staff()
                        ? Map.<Long, Map<Long, Map<String, Object>>>of()
                        : attempts.recent(c, all, Set.of(actor.user()), false);
        for (var a : all) {
            var row = a.view();
            if (a.exam()) row.put("examUrl", exams.page());
            if (!c.staff() && a.graded()) {
                var mark = recent.getOrDefault(a.id(), Map.of()).get(actor.user());
                row.put("status", a.exam() ? "UNPUBLISHED" : "MISSING");
                if (mark != null) row.putAll(pick(mark, "status", "score", "feedback", "late"));
            }
            result.add(row);
        }
        return result;
    }

    private final Exams exams;

    @GetMapping("/courses/{cid}/activities")
    Map<String, Object> activities(@PathVariable long cid) {
        return map("items", activities(roster.get(cid)));
    }

    @GetMapping({"/todo", "/calendar", "/notifications"})
    Map<String, Object> timeline(jakarta.servlet.http.HttpServletRequest request) {
        String endpoint = request.getServletPath();
        var result = new ArrayList<Map<String, Object>>();
        boolean notice = endpoint.equals("/notifications");
        var seen =
                notice
                        ? new HashSet<>(
                                db.sql.queryForList(
                                        "SELECT activity_id FROM read_receipts WHERE user_id=?",
                                        Long.class,
                                        actor.user()))
                        : Set.of();
        for (var c : roster.courses()) {
            if (c.guardian() || flag(c.source(), "archived")) continue;
            if (c.staff()) actor.members((String) c.source().get("selection_id"));
            for (var row : activities(c)) {
                if (row.get("state").equals("DRAFT")) continue;
                if (notice) {
                    if (row.get("state").equals("PUBLISHED"))
                        result.add(
                                map(
                                        "id",
                                        row.get("id"),
                                        "activityId",
                                        row.get("id"),
                                        "courseId",
                                        c.id(),
                                        "body",
                                        c.source().get("title") + " · " + row.get("title"),
                                        "createdAt",
                                        row.get("publishAt"),
                                        "read",
                                        seen.contains(id(row, "id"))));
                } else if (endpoint.equals("/calendar")) {
                    if (row.get("dueAt") != null || row.get("state").equals("SCHEDULED"))
                        result.add(row);
                } else if (!Set.of("ANNOUNCEMENT", "MATERIAL").contains(row.get("kind"))
                        && !Set.of("SUBMITTED", "RETURNED")
                                .contains(row.getOrDefault("status", "MISSING"))) result.add(row);
            }
        }
        result.sort(
                notice
                        ? Comparator.comparing(
                                        (Map<String, Object> row) -> time(row.get("createdAt")))
                                .reversed()
                        : Comparator.comparing(
                                row -> time(row.get("dueAt")),
                                Comparator.nullsLast(Comparator.naturalOrder())));
        return map("items", result);
    }

    @PutMapping("/notifications/{aid}/read")
    Map<String, Object> mark(@PathVariable long aid) {
        allow(lessons.get(aid).state().equals("PUBLISHED"));
        db.sql.update(
                "INSERT INTO read_receipts(user_id,activity_id) VALUES(?,?) ON CONFLICT DO NOTHING",
                actor.user(),
                aid);
        return map("read", true);
    }
}
