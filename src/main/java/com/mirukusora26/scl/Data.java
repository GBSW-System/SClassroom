package com.mirukusora26.scl;

import org.springframework.http.HttpStatus;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Component;
import org.springframework.web.server.ResponseStatusException;

import tools.jackson.core.type.TypeReference;
import tools.jackson.databind.ObjectMapper;

import java.math.BigDecimal;
import java.time.*;
import java.util.*;

/** API 입력은 허용 목록으로 재구성한다. SQL의 JSONB도 동일한 형식으로 읽는다. */
@Component
class Data {
    final JdbcTemplate sql;
    final ObjectMapper json;

    Data(JdbcTemplate sql, ObjectMapper json) {
        this.sql = sql;
        this.json = json;
    }

    String encode(Object v) {
        return json.writeValueAsString(v);
    }

    Map<String, Object> object(Object v) {
        return json.readValue(v.toString(), new TypeReference<Map<String, Object>>() {});
    }

    List<Map<String, Object>> rows(Object v) {
        return json.readValue(v.toString(), new TypeReference<List<Map<String, Object>>>() {});
    }

    List<?> array(Object v) {
        return json.readValue(v.toString(), List.class);
    }

    Map<String, Object> one(String query, Object... args) {
        return sql.queryForList(query, args).stream().findFirst().orElseThrow(Data::missing);
    }

    long insert(String query, Object... args) {
        return sql.queryForObject(query, Long.class, args);
    }

    static ResponseStatusException missing() {
        return new ResponseStatusException(HttpStatus.NOT_FOUND, "항목이 없습니다.");
    }

    static void allow(boolean ok) {
        if (!ok) throw new ResponseStatusException(HttpStatus.FORBIDDEN, "이 작업에 대한 권한이 없습니다.");
    }

    static void check(boolean ok, String why) {
        if (!ok) throw new ResponseStatusException(HttpStatus.BAD_REQUEST, why);
    }

    static void current(boolean ok) {
        if (!ok) throw new ResponseStatusException(HttpStatus.CONFLICT, "상태가 변경되었습니다. 다시 조회해 주세요.");
    }

    static Map<String, Object> map(Object... fields) {
        var m = new LinkedHashMap<String, Object>();
        for (int i = 0; i < fields.length; i += 2) m.put((String) fields[i], fields[i + 1]);
        return m;
    }

    static Map<String, Object> pick(Map<String, Object> src, String... keys) {
        var m = map();
        for (String key : keys) if (src.containsKey(key)) m.put(key, src.get(key));
        return m;
    }

    static String text(Map<String, Object> src, String key, int max) {
        Object o = src.get(key);
        if (o == null) return "";
        check(
                o instanceof String && o.toString().length() <= max && !o.toString().contains("\0"),
                key + " 형식을 확인해 주세요.");
        return (String) o;
    }

    static String required(Map<String, Object> src, String key, int max) {
        String v = text(src, key, max).strip();
        check(!v.isBlank(), key + " 값이 필요합니다.");
        return v;
    }

    static boolean flag(Map<String, Object> src, String key) {
        check(src.get(key) == null || src.get(key) instanceof Boolean, key + " 형식이 잘못되었습니다.");
        return Boolean.TRUE.equals(src.get(key));
    }

    static long number(Object o) {
        check(o instanceof Long || o instanceof Integer || o instanceof Short, "정수가 필요합니다.");
        return ((Number) o).longValue();
    }

    static long id(Object o) {
        long v = number(o);
        check(v > 0, "식별자는 양수여야 합니다.");
        return v;
    }

    static long id(Map<String, Object> src, String key) {
        return id(src.get(key));
    }

    static BigDecimal amount(Object o) {
        check(o instanceof Number, "점수는 숫자로 입력해 주세요.");
        var v = new BigDecimal(o.toString());
        check(
                v.signum() >= 0 && v.compareTo(BigDecimal.valueOf(100000)) <= 0 && v.scale() <= 2,
                "점수 범위를 확인해 주세요.");
        return v;
    }

    static List<?> list(Map<String, Object> src, String key, int max) {
        Object value = src.get(key);
        if (!src.containsKey(key)) return List.of();
        check(value instanceof List<?> l && l.size() <= max, key + " 목록을 확인해 주세요.");
        return (List<?>) value;
    }

    @SuppressWarnings("unchecked")
    static Map<String, Object> obj(Object value) {
        check(value instanceof Map, "객체가 필요합니다.");
        return (Map<String, Object>) value;
    }

    static List<Long> ids(Map<String, Object> src, String key, int max) {
        return list(src, key, max).stream().map(Data::id).distinct().toList();
    }

    static Instant time(Object ts) {
        if (ts == null) return null;
        return ts instanceof java.sql.Timestamp t ? t.toInstant() : Instant.parse(ts.toString());
    }

    static String choice(String value, String... options) {
        check(Arrays.asList(options).contains(value), "지원하지 않는 항목입니다.");
        return value;
    }
}
