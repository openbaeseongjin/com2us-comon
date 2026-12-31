# 실패한 초기 모델 실험 보관소

모든 데이터는 네 명의 AI가 실제 시뮬레이션에서 만든 합성 경기이며 유저 기록은 없습니다. 이 디렉터리의 가중치는 현재 배포에 사용하지 않습니다.

- V1은 학습 2회, held-out 좌석 4회 및 VS 과거 모델 평가를 종료했습니다.
- V2는 학습 2회 checkpoint 경계까지만 실시하고 중단했습니다. 최종 평가 또는 승격 근거가 없습니다.
- 세부 실험 결과와 제약은 [V3 구조 검토](../../../docs/research/hero-ai/design/policy-architecture-v3.md#왜-v1과-v2를-배포하지-않는가)를 참고합니다.
- gzip 파일은 Node의 `zlib.gunzipSync` 또는 gzip 지원 도구로 풀 수 있습니다. V2의 `resume.json`에는 모델·Adam 상태·상대 pool·실제 경기 checkpoint와 정책 schema가 담겨 있습니다. V3와 호환되지 않습니다.

실제 실행한 명령:

```sh
node tools/train-selfplay.mjs --schema=1 --teacher=1 --iterations=2 --episodes=2 --bcEpochs=4 --ppoEpochs=2 --evaluations=4 --maxTicks=3600 --out=artifacts/policy-training-v1
node tools/train-selfplay.mjs --schema=2 --teacher=2 --iterations=3 --episodes=2 --bcEpochs=16 --ppoEpochs=2 --evaluations=4 --maxTicks=3600 --out=artifacts/policy-training-v2
```

V2는 2회 갱신 직후 중단했습니다. V1은 이 도구의 최초 버전에서 실행되어 전체 optimizer 재개 상태를 저장하지 않았습니다. 현재 구현은 V2부터 checkpoint 경계에서 상태를 완전히 저장합니다. 새 아키텍처 승인 전 이 명령을 실행하지 마세요.
