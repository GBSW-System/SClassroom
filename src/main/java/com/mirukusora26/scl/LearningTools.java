package com.mirukusora26.scl;

import static com.mirukusora26.scl.Data.*;

import jakarta.annotation.PreDestroy;

import org.springframework.core.env.Environment;
import org.springframework.http.HttpStatus;
import org.springframework.transaction.annotation.Transactional;
import org.springframework.web.bind.annotation.*;
import org.springframework.web.server.ResponseStatusException;

import java.net.URI;
import java.net.http.*;
import java.nio.charset.StandardCharsets;
import java.time.Duration;
import java.util.*;

/** 연결 주소와 기관별 인증은 운영자가 선택한다. 수업 입력으로 서버의 호출 주소를 변경할 수 없다. */
@RestController
class LearningTools {
    enum Kind {
        DOCUMENT("공동 문서"),
        MEETING("화상 수업"),
        ORIGINALITY("독창성 보고서"),
        AI("학습 질문"),
        SIS("학사 성적 전송");
        final String label;

        Kind(String label) {
            this.label = label;
        }

        boolean privateWork() {
            return this == ORIGINALITY || this == SIS;
        }
    }

    private record Adapter(URI endpoint, String secret, URI launchOrigin) {
        @Override
        public String toString() {
            return "[configured]";
        }
    }

    private final Map<Kind, Adapter> providers = new EnumMap<>(Kind.class);
    private final HttpClient client =
            HttpClient.newBuilder()
                    .connectTimeout(Duration.ofSeconds(2))
                    .followRedirects(HttpClient.Redirect.NEVER)
                    .build();
    private final Lessons lessons;
    private final Actor actor;
    private final Data db;
    private final long serviceId;

    LearningTools(Environment env, Lessons lessons, Actor actor, Data db) {
        this.lessons = lessons;
        this.actor = actor;
        this.db = db;
        serviceId = env.getRequiredProperty("sbe.core.service-id", Long.class);
        boolean local = env.getProperty("sbe.core.allow-loopback-http", Boolean.class, false);
        for (Kind kind : Kind.values()) {
            String name = "SCL_TOOL_" + kind + "_";
            String endpoint = env.getProperty(name + "URL", "");
            if (endpoint.isBlank()) continue;
            String token = env.getRequiredProperty(name + "TOKEN");
            if (token.isBlank() || token.chars().anyMatch(c -> c < 33 || c > 126))
                throw new IllegalArgumentException(name + "TOKEN");
            String origin = env.getProperty(name + "ORIGIN", "");
            URI launch = origin.isBlank() ? null : URI.create(Connections.base(origin, "", false));
            providers.put(
                    kind,
                    new Adapter(URI.create(Connections.base(endpoint, "", local)), token, launch));
        }
    }

    @PreDestroy
    void stop() {
        client.shutdownNow();
    }

    private boolean available(Lesson a, Kind kind) {
        return providers.containsKey(kind)
                && !a.exam()
                && a.state().equals("PUBLISHED")
                && !flag(a.course().source(), "archived")
                && (!kind.privateWork() || a.graded() && a.course().staff());
    }

    @GetMapping("/activities/{aid}/tools")
    Map<String, Object> list(@PathVariable long aid) {
        var a = lessons.get(aid);
        return map(
                "items",
                providers.keySet().stream()
                        .filter(k -> available(a, k))
                        .map(k -> map("kind", k.name(), "key", k.name(), "label", k.label))
                        .toList());
    }

    @Transactional
    @PostMapping("/activities/{aid}/tools/{key}")
    Map<String, Object> invoke(
            @PathVariable long aid, @PathVariable Kind key, @RequestBody Map<String, Object> body) {
        var lesson = lessons.get(aid);
        allow(available(lesson, key));
        var payload = map("kind", key.name());
        var requestId = UUID.randomUUID().toString();
        if (key == Kind.AI) {
            payload.put("prompt", required(body, "prompt", 2000));
        } else if (key == Kind.DOCUMENT || key == Kind.MEETING) {
            payload.putAll(
                    map(
                            "courseId",
                            lesson.course().id(),
                            "activityId",
                            aid,
                            "role",
                            lesson.course().role()));
        } else {
            long uid = id(body, "userId"), version = id(body, "version");
            allow(lesson.targets(uid) && lessons.roster.students(lesson.course()).containsKey(uid));
            db.sql.queryForList(
                    "SELECT pg_advisory_xact_lock(hashtextextended(?,0))", aid + ":" + uid);
            var latest =
                    db.one(
                            """
                            SELECT version,body,score,status FROM attempts
                            WHERE activity_id=? AND user_id=? ORDER BY version DESC LIMIT 1
                            """,
                            aid,
                            uid);
            current(id(latest, "version") == version);
            allow(Set.of("SUBMITTED", "RETURNED").contains(latest.get("status")));
            if (key == Kind.ORIGINALITY) {
                payload.put("submission", required(latest, "body", 50000));
            } else {
                allow("RETURNED".equals(latest.get("status")) && latest.get("score") != null);
                requestId = serviceId + "-" + aid + "-" + uid + "-" + version;
                if (db.sql.update(
                                "INSERT INTO grade_deliveries(activity_id,user_id,version,sent_by)"
                                    + " VALUES(?,?,?,?) ON CONFLICT DO NOTHING",
                                aid,
                                uid,
                                version,
                                actor.teacher())
                        == 0) return map("text", "이미 전송한 평가입니다.");
                payload.putAll(
                        map(
                                "courseId",
                                lesson.course().id(),
                                "activityId",
                                aid,
                                "userId",
                                uid,
                                "version",
                                version,
                                "score",
                                latest.get("score"),
                                "maxPoints",
                                lesson.points()));
            }
        }
        return send(providers.get(key), requestId, payload);
    }

    static boolean validLaunch(URI allowed, URI target) {
        return allowed != null
                && "https".equals(target.getScheme())
                && target.getRawUserInfo() == null
                && allowed.getHost().equalsIgnoreCase(target.getHost())
                && allowed.getPort() == target.getPort()
                && !target.toString().contains("\\");
    }

    private Map<String, Object> send(
            Adapter adapter, String requestId, Map<String, Object> payload) {
        var error =
                new ResponseStatusException(HttpStatus.BAD_GATEWAY, "외부 학습 도구의 응답을 확인할 수 없습니다.");
        var request =
                HttpRequest.newBuilder(adapter.endpoint())
                        .timeout(Duration.ofSeconds(8))
                        .header("Authorization", "Bearer " + adapter.secret())
                        .header("Content-Type", "application/json")
                        .header("Idempotency-Key", requestId)
                        .POST(HttpRequest.BodyPublishers.ofString(db.encode(payload)))
                        .build();
        try {
            var response =
                    client.send(
                            request,
                            HttpResponse.BodyHandlers.limiting(
                                    HttpResponse.BodyHandlers.ofByteArray(), 65536));
            if (response.statusCode() != 200) throw error;
            var output = db.object(new String(response.body(), StandardCharsets.UTF_8));
            var result = map();
            if (output.get("url") instanceof String url) {
                if (url.length() > 4096 || !validLaunch(adapter.launchOrigin(), URI.create(url)))
                    throw error;
                result.put("url", url);
            }
            if (output.get("text") instanceof String text
                    && !text.isBlank()
                    && text.length() <= 16000) result.put("text", text);
            if (result.isEmpty()) throw error;
            return result;
        } catch (InterruptedException e) {
            Thread.currentThread().interrupt();
            throw error;
        } catch (java.io.IOException
                | IllegalArgumentException
                | tools.jackson.core.JacksonException e) {
            throw error;
        }
    }
}
