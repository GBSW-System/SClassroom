package com.mirukusora26.scl;

import static com.mirukusora26.scl.Data.*;

import com.mirukusora26.sbe.starter.CoreDelegationClient;

import jakarta.annotation.PreDestroy;
import jakarta.servlet.http.HttpServletRequest;

import org.springframework.core.env.Environment;
import org.springframework.http.*;
import org.springframework.http.client.JdkClientHttpRequestFactory;
import org.springframework.scheduling.annotation.Scheduled;
import org.springframework.stereotype.Component;
import org.springframework.web.bind.annotation.*;
import org.springframework.web.client.*;
import org.springframework.web.context.annotation.RequestScope;
import org.springframework.web.server.ResponseStatusException;

import java.net.*;
import java.net.http.HttpClient;
import java.time.*;
import java.util.*;
import java.util.concurrent.ConcurrentHashMap;

/** 서버 설정에서만 상대 서비스를 선택한다. 요청 본문에는 서비스 토큰을 받지 않는다. */
@Component
class Connections {
    final String serviceToken, examPage;
    final long serviceId, examService;
    final RestClient core, exams;
    private final HttpClient http =
            HttpClient.newBuilder()
                    .connectTimeout(Duration.ofSeconds(2))
                    .followRedirects(HttpClient.Redirect.NEVER)
                    .build();

    Connections(Environment env) {
        boolean local = env.getProperty("sbe.core.allow-loopback-http", Boolean.class, false);
        serviceToken = env.getRequiredProperty("sbe.core.service-token");
        serviceId = env.getRequiredProperty("sbe.core.service-id", Long.class);
        if (serviceToken.isBlank() || serviceId <= 0)
            throw new IllegalStateException("SBE 서비스 계정이 필요합니다.");
        core = client(env.getRequiredProperty("sbe.core.base-url"), "/api/sbe", local);
        examService = env.getProperty("SCL_SOJ_SERVICE_ID", Long.class, 0L);
        exams =
                examService > 0
                        ? client(env.getRequiredProperty("SCL_SOJ_URL"), "/api/soj", local)
                        : null;
        String page = env.getProperty("SCL_SOJ_PUBLIC_URL", "");
        examPage = page.isBlank() ? null : base(page, "/api/soj", local) + "/exams.html";
    }

    static String base(String url, String suffix, boolean local) {
        URI u = URI.create(url);
        if (u.getHost() == null
                || u.getRawUserInfo() != null
                || u.getQuery() != null
                || u.getFragment() != null
                || !("https".equals(u.getScheme())
                        || (local
                                && "http".equals(u.getScheme())
                                && InetAddress.ofLiteral(u.getHost()).isLoopbackAddress()))) {
            throw new IllegalArgumentException("서비스 URL을 확인하세요.");
        }
        String base = url.replaceFirst("/+$", "");
        return base.endsWith(suffix) ? base : base + suffix;
    }

    private RestClient client(String url, String suffix, boolean local) {
        var factory = new JdkClientHttpRequestFactory(http);
        factory.setReadTimeout(Duration.ofSeconds(6));
        return RestClient.builder()
                .baseUrl(base(url, suffix, local))
                .requestFactory(factory)
                .build();
    }

    @PreDestroy
    void stop() {
        http.shutdownNow();
    }

    Map<String, Object> call(RestClient client, String path, String token, Object payload) {
        if (client == null)
            throw new ResponseStatusException(
                    HttpStatus.SERVICE_UNAVAILABLE, "외부 서비스가 설정되지 않았습니다.");
        var request = client.method(payload == null ? HttpMethod.GET : HttpMethod.POST).uri(path);
        if (token != null) request.headers(h -> h.setBearerAuth(token));
        if (payload != null) request.contentType(MediaType.APPLICATION_JSON).body(payload);
        var result =
                request.retrieve()
                        .onStatus(
                                s -> !s.is2xxSuccessful(),
                                (req, res) -> {
                                    int status = res.getStatusCode().value();
                                    if (status == 401)
                                        throw new ResponseStatusException(
                                                HttpStatus.UNAUTHORIZED, "로그인이 필요합니다.");
                                    if (status == 403) allow(false);
                                    if (status == 404) throw missing();
                                    if (status == 409) current(false);
                                    if (status == 400) check(false, "연결된 서비스의 요청 조건을 확인해 주세요.");
                                    throw new ResponseStatusException(
                                            status == 429
                                                    ? HttpStatus.TOO_MANY_REQUESTS
                                                    : HttpStatus.BAD_GATEWAY,
                                            "연결된 서비스가 요청을 처리하지 못했습니다.");
                                })
                        .body(Map.class);
        return result == null ? map() : obj(result);
    }

    Map<String, Object> directory(String path, Object body) {
        return call(core, "/service-account/" + path, serviceToken, body);
    }
}

/** 사용자 권한과 명단을 HTTP 요청 간에 캐시하지 않는다. */
@Component
@RequestScope
class Actor {
    private final Connections links;
    private final HttpServletRequest request;
    private final CoreDelegationClient auth;
    private Long subject;
    private Set<String> mine;
    private final Map<String, Map<Long, String>> loaded = new HashMap<>();

    Actor(Connections links, HttpServletRequest request, CoreDelegationClient auth) {
        this.links = links;
        this.request = request;
        this.auth = auth;
    }

    boolean teaching() {
        return "true".equals(request.getHeader("X-Teaching"));
    }

    long user() {
        if (subject == null)
            subject =
                    auth.requireUser(
                            request.getHeader("Authorization"),
                            teaching() ? "groups.teach" : "groups.self");
        return subject;
    }

    long teacher() {
        allow(teaching());
        return user();
    }

    long student() {
        allow(!teaching());
        if (subject == null)
            subject = auth.requireStudent(request.getHeader("Authorization"), "groups.self");
        else
            allow(
                    subject
                            == auth.requireStudent(
                                    request.getHeader("Authorization"), "groups.self"));
        return subject;
    }

    String examToken() {
        return request.getHeader("X-Exam-Token");
    }

    Map<String, Object> directory(String path, Map<String, Object> body) {
        user();
        body.put("token", request.getHeader("Authorization").substring(7));
        return links.directory("delegations/directory/" + path, body);
    }

    Set<String> selections() {
        if (mine == null) {
            var response = directory("my-selections", map());
            mine = new HashSet<>();
            for (Object v : list(response, "selectionIds", 100000)) mine.add(v.toString());
        }
        return mine;
    }

    // 부교사 자신이 지명되었는지만 확인한다. 학생 명단은 아래의 교사 위임 경로로 별도 확인한다.
    boolean appointed(String selection) {
        if (selection == null || !selection.matches("[A-Za-z0-9_-]{1,128}")) return false;
        long uid = teacher();
        try {
            var page =
                    links.directory(
                            "directory/selections/" + selection + "/members", map("limit", 1));
            var items = list(page, "items", 1);
            return items.size() == 1
                    && id(obj(items.getFirst()), "userId") == uid
                    && page.get("nextAfterId") == null;
        } catch (ResponseStatusException e) {
            if (e.getStatusCode().value() == 403 || e.getStatusCode().value() == 404) return false;
            throw e;
        }
    }

    // 서비스 자격으로 명단을 읽기 전에 호출자의 해당 수업 역할을 먼저 확인한다.
    Map<Long, String> members(String selection) {
        if (selection == null) return Map.of();
        return loaded.computeIfAbsent(
                selection,
                key -> {
                    check(key.matches("[A-Za-z0-9_-]{1,128}"), "명단 ID를 확인해 주세요.");
                    var roster = new LinkedHashMap<Long, String>();
                    long cursor = 0;
                    while (true) {
                        var body = map("limit", 500);
                        if (teaching())
                            body.put("token", request.getHeader("Authorization").substring(7));
                        if (cursor != 0) body.put("afterId", cursor);
                        var page =
                                links.directory("directory/selections/" + key + "/members", body);
                        for (Object item : list(page, "items", 500)) {
                            var p = obj(item);
                            roster.put(id(p, "userId"), required(p, "name", 256));
                        }
                        if (page.get("nextAfterId") == null) break;
                        long next = id(page, "nextAfterId");
                        current(next > cursor);
                        cursor = next;
                    }
                    return Collections.unmodifiableMap(roster);
                });
    }
}

@RestController
class Sessions {
    private final Connections links;
    private final Actor actor;
    private final Map<String, Login> sessions = new ConcurrentHashMap<>();

    private record Login(String access, boolean teaching, Instant until) {
        @Override
        public String toString() {
            return "[redacted]";
        }
    }

    Sessions(Connections links, Actor actor) {
        this.links = links;
        this.actor = actor;
    }

    @PostMapping("/session")
    Map<String, Object> login(@RequestBody Map<String, Object> body) {
        boolean teacher = flag(body, "teacher");
        required(body, "loginId", 256);
        required(body, "password", 1024);
        var account =
                links.call(links.core, "/auth/login", null, pick(body, "loginId", "password"));
        var login =
                new Login(
                        required(account, "accessToken", 4096),
                        teacher,
                        Instant.now().plusSeconds(3600));
        String key = UUID.randomUUID().toString();
        try {
            var result = issue(key, login);
            sessions.put(key, login);
            return result;
        } catch (RuntimeException e) {
            revoke(login);
            throw e;
        }
    }

    private Object delegate(Login login, long sid, String scope) {
        return required(
                links.call(
                        links.core,
                        "/me/delegations",
                        login.access,
                        map("serviceId", sid, "scope", scope)),
                "token",
                4096);
    }

    private Map<String, Object> issue(String key, Login login) {
        var me = links.call(links.core, "/me", login.access, null);
        var result =
                map(
                        "userId",
                        id(me, "id"),
                        "name",
                        me.get("name"),
                        "teacher",
                        login.teaching,
                        "logoutKey",
                        key,
                        "token",
                        delegate(
                                login,
                                links.serviceId,
                                login.teaching ? "groups.teach" : "groups.self"));
        if (links.examService > 0) {
            try {
                result.put(
                        "examToken",
                        delegate(
                                login,
                                links.examService,
                                login.teaching ? "groups.teach" : "groups.self"));
            } catch (ResponseStatusException e) {
                if (e.getStatusCode().value() != 403 && e.getStatusCode().value() != 404) throw e;
            }
        }
        return result;
    }

    @PostMapping("/session/refresh")
    Map<String, Object> refresh(@RequestBody Map<String, Object> body) {
        String key = required(body, "logoutKey", 64);
        var login = sessions.get(key);
        if (login == null || !login.until.isAfter(Instant.now()))
            throw new ResponseStatusException(HttpStatus.UNAUTHORIZED);
        return issue(key, login);
    }

    @PostMapping("/logout")
    Map<String, Object> logout(@RequestBody Map<String, Object> body) {
        String key = required(body, "logoutKey", 64);
        var login = sessions.get(key);
        if (login != null) {
            revoke(login);
            sessions.remove(key, login);
        }
        return map("ok", true);
    }

    private void revoke(Login login) {
        try {
            links.call(links.core, "/auth/logout", login.access, map());
        } catch (ResponseStatusException e) {
            if (e.getStatusCode().value() != 401) throw e;
        }
    }

    @Scheduled(fixedDelay = 60_000)
    void expire() {
        sessions.forEach(
                (key, login) -> {
                    if (login.until.isAfter(Instant.now())) return;
                    try {
                        revoke(login);
                    } catch (RestClientException | ResponseStatusException ignored) {
                        /* 세션 키 자체는 폐기한다. */
                    }
                    sessions.remove(key, login);
                });
    }

    @PostMapping("/directory/{type:users|groups}/search")
    Map<String, Object> search(@PathVariable String type, @RequestBody Map<String, Object> body) {
        actor.teacher();
        return actor.directory(type + "/search", pick(body, "query", "kind", "afterId", "limit"));
    }
}
