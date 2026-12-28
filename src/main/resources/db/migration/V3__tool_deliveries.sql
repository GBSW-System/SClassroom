-- 발송 성공을 확인한 정확한 반환 버전만 중복 방지한다. 제출 본문과 외부 세션 URL은 저장하지 않는다.
CREATE TABLE grade_deliveries (
    activity_id bigint NOT NULL, user_id bigint NOT NULL, version bigint NOT NULL,
    sent_by bigint NOT NULL, sent_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (activity_id,user_id,version),
    FOREIGN KEY (activity_id,user_id,version) REFERENCES attempts
);
