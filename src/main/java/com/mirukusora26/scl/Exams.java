package com.mirukusora26.scl;

import static com.mirukusora26.scl.Data.*;

import org.springframework.transaction.annotation.Transactional;
import org.springframework.web.bind.annotation.*;
import org.springframework.web.client.RestClientException;
import org.springframework.web.server.ResponseStatusException;

import java.util.*;

/** 시험은 SOJ의 공개 상태와 채점 버전을 따른다. 연동되지 않은 수업에는 외부 호출이 없다. */
@RestController
class Exams {
    final Data db;
    final Actor actor;
    final Connections links;
    final Lessons lessons;

    Exams(Data db, Actor actor, Connections links, Lessons lessons) {
        this.db = db;
        this.actor = actor;
        this.links = links;
        this.lessons = lessons;
    }

    Map<String, Object> book(long exam, Set<Long> targets) {
        long teacher = actor.teacher();
        allow(actor.examToken() != null);
        var book =
                links.call(
                        links.exams,
                        "/teaching/exams/" + exam + "/gradebook",
                        actor.examToken(),
                        null);
        allow(id(book, "teacherId") == teacher && id(book, "examId") == exam);
        var roster = new HashSet<Long>();
        for (Object item : list(book, "items", 100000)) {
            var row = obj(item);
            current(roster.add(id(row, "userId")));
            current(
                    row.get("score") == null
                            || amount(row.get("score")).compareTo(amount(book.get("totalPoints")))
                                    <= 0);
        }
        check(roster.equals(targets), "시험 확정 명단과 수업 배정 대상이 일치하지 않습니다.");
        return book;
    }

    String page() {
        return links.examPage;
    }

    boolean save(long aid, Map<String, Object> book) {
        return db.sql.update(
                        """
                        INSERT INTO exam_imports(activity_id,revision,published,results) VALUES(?,?,?,?::jsonb)
                        ON CONFLICT DO NOTHING
                        """,
                        aid,
                        id(book, "revision"),
                        flag(book, "published"),
                        db.encode(book.get("items")))
                == 1;
    }

    @PostMapping("/activities/{aid}/sync")
    @Transactional
    Map<String, Object> refresh(@PathVariable long aid) {
        var lesson = lessons.get(aid);
        lesson.course().teach();
        lesson.course().writable();
        allow(lesson.exam() && id(lesson.row(), "author_id") == actor.teacher());
        var book = book(id(lesson.row(), "exam_id"), lesson.audience());
        current(
                time(book.get("startsAt")).equals(time(lesson.row().get("publish_at")))
                        && time(book.get("endsAt")).equals(lesson.due())
                        && amount(book.get("totalPoints")).compareTo(lesson.points()) == 0);
        long revision = id(book, "revision");
        // 이미 반영한 버전은 INSERT나 행 잠금 없이 끝낸다. 다른 버전끼리 경합하면 잠금 후 다시 읽는다.
        boolean changed = false;
        if (!db.sql
                .queryForList(
                        """
                        SELECT id FROM activities a
                        WHERE a.id=? AND (SELECT revision FROM exam_imports WHERE activity_id=a.id
                                           ORDER BY revision DESC LIMIT 1) IS DISTINCT FROM ?
                        FOR UPDATE
                        """,
                        aid,
                        revision)
                .isEmpty()) {
            long last =
                    db.sql.queryForObject(
                            "SELECT coalesce(max(revision),0) FROM exam_imports WHERE"
                                + " activity_id=?",
                            Long.class,
                            aid);
            current(revision >= last);
            changed = revision > last && save(aid, book);
        }
        return map("revision", revision, "changed", changed, "published", flag(book, "published"));
    }

    Map<Long, Map<String, Object>> marks(Lesson lesson) {
        Map<Long, Map<String, Object>> result = new HashMap<>();
        if (lesson.course().guardian()) return result;
        long exam = id(lesson.row(), "exam_id");
        var saved =
                db.one(
                        "SELECT * FROM exam_imports WHERE activity_id=? ORDER BY revision DESC"
                                + " LIMIT 1",
                        lesson.id());
        if (lesson.course().staff()) {
            if (id(lesson.row(), "author_id") != actor.user()) return result;
            for (var mark : db.rows(saved.get("results")))
                result.put(id(mark, "userId"), submission(mark, id(saved, "revision")));
        } else if (actor.examToken() != null && flag(saved, "published")) {
            // 교사의 마지막 동기화 이후 재채점 또는 비공개가 되면 이전 점수도 노출하지 않는다.
            try {
                var grade =
                        links.call(
                                links.exams, "/exams/" + exam + "/grade", actor.examToken(), null);
                if (id(grade, "userId") == actor.user()
                        && id(grade, "examId") == exam
                        && flag(grade, "published")
                        && id(grade, "revision") == id(saved, "revision"))
                    result.put(actor.user(), submission(grade, id(saved, "revision")));
            } catch (RestClientException | ResponseStatusException unavailable) {
                /* 연결 실패 시 비공개 */
            }
        }
        return result;
    }

    private Map<String, Object> submission(Map<String, Object> item, long revision) {
        String status =
                number(item.get("attempts")) == 0
                        ? "MISSING"
                        : item.get("score") == null ? "SUBMITTED" : "RETURNED";
        return map(
                "userId",
                item.get("userId"),
                "version",
                revision,
                "status",
                status,
                "late",
                false,
                "score",
                item.get("score"),
                "attempts",
                item.get("attempts"),
                "adjustedEndsAt",
                item.get("adjustedEndsAt"));
    }
}
