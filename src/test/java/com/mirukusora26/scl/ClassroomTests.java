package com.mirukusora26.scl;

import static com.mirukusora26.scl.Data.*;

import static org.junit.jupiter.api.Assertions.*;

import org.junit.jupiter.api.Test;
import org.springframework.web.server.ResponseStatusException;

import java.math.BigDecimal;
import java.net.URI;
import java.time.Instant;
import java.util.*;

class ClassroomTests {
    @Test
    void restrictedEmptyAudienceDoesNotMeanEveryone() {
        var a = new Lesson(7, null, map("all_students", false), map(), Set.of());
        assertFalse(a.targets(12));
        assertFalse(a.targets(1));
        assertTrue(new Lesson(8, null, map("all_students", true), map(), Set.of()).targets(12));
    }

    @Test
    void studentsDoNotReceiveSolutionsOrOtherRecipients() {
        var c = new Course(2, "STUDENT", map());
        var data =
                map(
                        "groupIds",
                        List.of(3),
                        "userIds",
                        List.of(12, 13),
                        "fileIds",
                        List.of(7),
                        "questions",
                        List.of(map("prompt", "How?", "choices", List.of("A", "B"), "answer", 1)));
        var a =
                new Lesson(
                        7,
                        c,
                        map("draft", false, "publish_at", Instant.EPOCH, "all_students", false),
                        data,
                        Set.of(12L, 13L));
        assertFalse(a.visible(10));
        assertTrue(a.visible(12));
        var view = a.view();
        for (String key : List.of("groupIds", "userIds", "fileIds"))
            assertFalse(view.containsKey(key));
        assertFalse(obj(list(view, "questions", 1).getFirst()).containsKey("answer"));
        assertTrue(obj(list(data, "questions", 1).getFirst()).containsKey("answer"));
    }

    @Test
    void scheduledAndDraftAreNotVisible() {
        var row =
                map(
                        "draft",
                        false,
                        "publish_at",
                        Instant.now().plusSeconds(10000),
                        "all_students",
                        true);
        var a = new Lesson(1, null, row, map(), Set.of());
        assertEquals("SCHEDULED", a.state());
        assertFalse(a.visible(1));
        row.put("draft", true);
        row.put("publish_at", Instant.EPOCH);
        assertEquals("DRAFT", a.state());
        assertFalse(a.visible(1));
    }

    @Test
    void weightedAndMissingScores() {
        var assignment = map("category", "A", "maxPoints", 100, "score", 80);
        var quiz = map("category", "B", "maxPoints", 50, "score", 25);
        var missing = map("category", "B", "maxPoints", 50, "score", null);
        var weights = map("A", 70, "B", 30);
        assertEquals(
                new BigDecimal("71.00"), Gradebook.average(List.of(assignment, quiz), weights));
        assertEquals(
                new BigDecimal("80.00"), Gradebook.average(List.of(assignment, missing), weights));
        assertEquals(new BigDecimal("70.00"), Gradebook.average(List.of(assignment, quiz), map()));
        assertNull(Gradebook.average(List.of(missing), weights));
    }

    @Test
    void csvEscapesFormulasAndQuotes() {
        assertEquals("\"' =1+1\"", Gradebook.cell(" =1+1"));
        assertEquals("\"a\"\"b c\"", Gradebook.cell("a\"b\nc"));
        assertEquals("\"'@sum\"", Gradebook.cell("@sum"));
    }

    @Test
    void requestNumbersAreStrict() {
        assertThrows(ResponseStatusException.class, () -> id(-2));
        assertThrows(ResponseStatusException.class, () -> id(1.5));
        assertThrows(ResponseStatusException.class, () -> amount(-1));
        assertThrows(ResponseStatusException.class, () -> amount(0.001));
        assertThrows(ResponseStatusException.class, () -> ids(map("userIds", null), "userIds", 5));
        assertEquals(List.of(1L, 2L), ids(map("userIds", List.of(1, 2L, 1)), "userIds", 5));
    }

    @Test
    void endpointAndLaunchOriginsAreBoundToOperatorConfig() {
        assertEquals(
                "https://example.invalid/api/sbe",
                Connections.base("https://example.invalid/api/sbe/", "/api/sbe", false));
        assertThrows(
                IllegalArgumentException.class,
                () -> Connections.base("http://127.0.0.1:8090", "", false));
        assertThrows(
                IllegalArgumentException.class,
                () -> Connections.base("http://192.0.2.1", "", true));
        URI origin = URI.create("https://tools.example.invalid");
        assertTrue(LearningTools.validLaunch(origin, origin.resolve("/join")));
        assertFalse(
                LearningTools.validLaunch(
                        origin, URI.create("https://tools.example.invalid:8888/join")));
        assertFalse(
                LearningTools.validLaunch(
                        origin, URI.create("https://tools.example.invalid@other.invalid")));
        assertFalse(LearningTools.validLaunch(null, origin));
    }
}
