-- 긴 본문이나 자유 서술형 피드백은 인덱스 키에 넣지 않는다.
CREATE INDEX attempt_grade ON attempts(activity_id,user_id,version DESC) INCLUDE(status,late,score);
CREATE INDEX attempt_feedback ON attempts(activity_id,user_id,version) WHERE feedback IS NOT NULL;
