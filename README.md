# com2us-comon

제3회 컴투스 컴:온(Com:ON) 게임 공모전 팀 저장소입니다. **BE A HERO**를 HTML 게임으로 함께 만들어 갑니다. 네 용사 중 마왕을 먼저 쓰러뜨린 한 명이 이깁니다. 다른 용사가 먼저 도전했다면 관전창을 눌러 마왕의 분신으로 막을 수 있습니다.

**[게임 바로 실행](https://openbaeseongjin.github.io/com2us-comon/)** · [조작법](be-a-hero-boss/README.md) · [개발 서버 실행과 빌드](be-a-hero-boss/source/README.md)

[함께 출발하기](be-a-hero-boss/README.md#함께-출발하기)에서 자동 매칭과 초대 코드 사용법을 확인하세요. 혼자 시작해도, 친구와 함께 시작해도 빈자리는 봇이 맡습니다.

`main`에 병합한 변경은 [GitHub Actions 배포](https://github.com/openbaeseongjin/com2us-comon/actions/workflows/pages.yml)가 끝나면 같은 주소에서 확인할 수 있습니다.

## 팀 문서

[개발 인계와 검증 결과](HANDOFF.md) · [남은 작업](TODO.md) · [단일 시뮬레이션](docs/prd/simulation.md) · [네 자리를 채우는 마을](docs/prd/matchmaking.md) · [메시 P2P와 롤백](docs/prd/peer-sync.md)

[보스전 입력 반응 시간 측정](https://openbaeseongjin.github.io/com2us-comon/?latency=1) · [측정값 읽는 법](be-a-hero-boss/source/docs/latency.md)

- 게임 기획은 [한 판의 흐름](docs/prd/match.md) · [사냥터 레벨](docs/prd/hunting.md) · [사냥터 경쟁과 전리품](docs/prd/loot.md) · [마왕과 분신](docs/prd/shadows.md) · [보스전 조작](docs/prd/combat.md) 순으로 읽어 보세요.
- [개발 플랫폼](docs/prd/platform.md)에서 HTML을 선택한 이유와 전투 갱신 기준을 확인하세요.
- [제안 목록](docs/proposals/README.md)에 팀에서 논의할 안건을 올려 주세요.
- [팀 역할과 책임(R&R)](docs/rnr.md) · [협업 방식](.agents/skills/project-workflow/SKILL.md) · [에이전트 안내](AGENTS.md) · [BLOOM 개선 후보](docs/bloom-feedback.md)
