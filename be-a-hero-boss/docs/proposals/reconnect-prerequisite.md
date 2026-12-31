# 기존 경기 재접속 선행 검증 (미출시)

## 판정

현재 운영 진입점의 고정 4인 Nostr group-v1은 새 페이지에서 기존 서명
identity를 복원하거나 이미 시작한 고정 방에 다시 입장하는 계약이 없다.
GameKit 0.86.0 dynamic-v1은 저장 identity와 세션/epoch, 재접속 probe를
지원하나 별도 프로토콜이다. 단순 API 교체는 전원 준비 barrier와 seat
계약을 보존하지 않는다. 이 브랜치는 worker 재부팅/복구 선행 조건을
검증하고, 실제 경기 재접속이나 제품 배포 완료를 주장하지 않는다.

## 재현

`be-a-hero-boss/source`에서:

- `node tools/check-reload-admission.mjs`: 실제 SDK signaling boundary에서
  memory adapter로 검사. group-v1에는 resume 키를 공급해도 서명 identity가
  전달되지 않음; dynamic-v1은 기존 서명 ID 재사용. relay 연결 전 중단하는
  계약 테스트이며 실제 다기기 연결 테스트가 아님.
- `node tools/check-reload-contract.mjs`: 네 개 실제 시뮬레이션 replica,
  B 제거 후 140 tick 경과, 같은 match/roster의 B 새 드라이버가 오직
  기존 GameKit checkpoint로 복원. tick 419 공통 확정, epoch 2,
  quorum 3/4, 오류 0. 이전 페이지의 공격 입력 수용 금지 확인.
- `node tools/check-rollback.mjs`: 기존 네 replica 지연 입력, 2:2
  정지/복원/타임아웃, 호스트 이전과 stale host 복구.

## 남은 계약

GameKit 공통 SDK에서 authenticated fixed-group admission/barrier 지원과
기존 roster/epoch/session 보존이 필요하다. 원래 signer 및 소속 seat 복원,
새 identity 및 stale session 거부, 모든 실제 인간의 시작 준비 확인,
재접속 중 원래 인간 roster 기준 과반(봇 제외), 기존 host failover 및
partition 안전성을 훼손하지 않는 것을 검증한 후 소비 게임의 실제
main/worker 경로에 연결한다. 저장 identity 만료와 경기 재접속 유예는
별개이며, 실기기 4대의 동일/상이 네트워크 지연과 단절을 관찰하기 전에
새로운 경기 유예 수치를 임의 확정하지 않는다.
