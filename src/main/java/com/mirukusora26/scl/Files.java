package com.mirukusora26.scl;

import static com.mirukusora26.scl.Data.*;

import org.springframework.http.*;
import org.springframework.transaction.annotation.Transactional;
import org.springframework.web.bind.annotation.*;

import java.nio.charset.StandardCharsets;
import java.util.*;

/** 파일의 번호는 열람 권한이 아니다. 원본, 수강생별 사본, 제출 첨부를 각각 검사한다. */
@RestController
class Files {
    private final Data db;
    private final Actor actor;
    private final Lessons lessons;

    Files(Data db, Actor actor, Lessons lessons) {
        this.db = db;
        this.actor = actor;
        this.lessons = lessons;
    }

    @PostMapping("/files")
    Map<String, Object> upload(@RequestBody Map<String, Object> body) {
        long uid = actor.user();
        String name = required(body, "name", 160);
        check(
                !name.matches(".*[/\\\\].*") && name.chars().noneMatch(Character::isISOControl),
                "파일 이름을 확인하세요.");
        byte[] data = Base64.getDecoder().decode(required(body, "data", 2796204));
        check(data.length > 0 && data.length <= 2097152, "파일은 2MiB 이하로 올려 주세요.");
        long id =
                db.insert(
                        "INSERT INTO materials(owner_id,name,data) VALUES(?,?,?) RETURNING id",
                        uid,
                        name,
                        data);
        return map("id", id, "name", name);
    }

    List<Long> owned(Map<String, Object> body) {
        var ids = ids(body, "fileIds", 8);
        if (!ids.isEmpty())
            allow(
                    db.sql.queryForObject(
                                    """
                                    SELECT count(*) FROM materials m WHERE owner_id=? AND id=ANY(?)
                                        AND NOT EXISTS (SELECT FROM student_copies WHERE copy_id=m.id)
                                    """,
                                    Integer.class,
                                    actor.user(),
                                    ids.toArray(Long[]::new))
                            == ids.size());
        return ids;
    }

    List<Map<String, Object>> names(List<Long> ids) {
        if (ids.isEmpty()) return List.of();
        return db.sql.queryForList(
                "SELECT id,name FROM materials WHERE id=ANY(?) ORDER BY id",
                (Object) ids.toArray(Long[]::new));
    }

    List<Map<String, Object>> attachments(Lesson lesson) {
        var ids = ids(lesson.content(), "fileIds", 8);
        if (lesson.course().staff() || !flag(lesson.content(), "perStudentCopy") || ids.isEmpty())
            return names(ids);
        long user = actor.user();
        // 동일 학생의 첫 열람이 동시에 와도 사본은 하나다. 서로 다른 수강생은 기다리지 않는다.
        db.sql.queryForList(
                "SELECT pg_advisory_xact_lock(hashtextextended(?,0))",
                "copies:" + lesson.id() + ":" + user);
        for (long id : ids)
            db.sql.update(
                    """
                    WITH copy AS (
                      INSERT INTO materials(owner_id,name,data)
                      SELECT ?,name,data FROM materials WHERE id=? AND NOT EXISTS
                        (SELECT FROM student_copies WHERE activity_id=? AND user_id=? AND file_id=?)
                      RETURNING id
                    ) INSERT INTO student_copies SELECT ?,?,?,id FROM copy
                    """,
                    user,
                    id,
                    lesson.id(),
                    user,
                    id,
                    lesson.id(),
                    user,
                    id);
        return db.sql.queryForList(
                """
                SELECT m.id,m.name FROM materials m JOIN student_copies s ON s.copy_id=m.id
                WHERE s.activity_id=? AND s.user_id=? ORDER BY m.id
                """,
                lesson.id(),
                user);
    }

    @GetMapping("/files/{fid}")
    @Transactional(readOnly = true)
    ResponseEntity<byte[]> download(@PathVariable long fid) {
        long uid = actor.user();
        var owner = db.one("SELECT owner_id FROM materials WHERE id=?", fid);
        var copies =
                db.sql.queryForList(
                        "SELECT activity_id,user_id FROM student_copies WHERE copy_id=?", fid);
        boolean granted = false;
        if (!copies.isEmpty()) {
            var copy = copies.getFirst();
            allow(id(copy, "user_id") == uid);
            granted = lessons.get(id(copy, "activity_id")).visible(uid);
        } else if (id(owner, "owner_id") == uid) granted = true;
        else {
            for (var ref :
                    db.sql.queryForList(
                            """
                            SELECT activity_id,0::bigint AS author FROM activity_files WHERE file_id=?
                            UNION SELECT activity_id,user_id FROM submission_files WHERE file_id=?
                            """,
                            fid,
                            fid)) {
                try {
                    var lesson = lessons.get(id(ref, "activity_id"));
                    long author = number(ref.get("author"));
                    granted =
                            author == 0
                                    ? lesson.course().staff()
                                            || !flag(lesson.content(), "perStudentCopy")
                                    : lesson.course().staff()
                                            && lessons.roster
                                                    .students(lesson.course())
                                                    .containsKey(author);
                    if (granted) break;
                } catch (org.springframework.web.server.ResponseStatusException e) {
                    if (!Set.of(403, 404).contains(e.getStatusCode().value())) throw e;
                }
            }
        }
        allow(granted);
        var file = db.one("SELECT name,data FROM materials WHERE id=?", fid);
        return ResponseEntity.ok()
                .contentType(MediaType.APPLICATION_OCTET_STREAM)
                .header(
                        HttpHeaders.CONTENT_DISPOSITION,
                        ContentDisposition.attachment()
                                .filename((String) file.get("name"), StandardCharsets.UTF_8)
                                .build()
                                .toString())
                .body((byte[]) file.get("data"));
    }
}
