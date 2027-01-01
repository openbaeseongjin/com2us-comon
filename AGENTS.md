# 작업 안내

작업 대상 게임의 README와 해당 게임 docs/README.md에서 제품·기술·연구·검증·제안·인계 원문을 찾는다. 팀 공통 문서는 [docs](docs/README.md)에 둔다. 연구 결과와 미채택 제안은 확정 제품 규칙으로 해석하지 않는다.

이 저장소에서는 사용자가 스킬 이름을 말하지 않아도 다음 지침을 적용한다.

- 모든 요청에서 먼저 [project-workflow](.agents/skills/project-workflow/SKILL.md)를 읽고 작업에 해당하는 절차를 따른다. 스킬 목록에 보이지 않아도 링크의 파일을 직접 읽는다.
- 새 대화에서 기존 개발을 이어갈 때는 [개발 인계](be-a-hero-boss/docs/management/handoff.md)와 [작업 큐](be-a-hero-boss/docs/management/todo.md)를 확인한다.
- 작업을 시작할 때 [멘탈모델 확인](.agents/skills/project-workflow/references/communication/intent.md)을 적용한다.
- 설계·구현·검증 전에는 [단일 시뮬레이션 원칙](be-a-hero-boss/docs/architecture/simulation.md)을 먼저 읽는다.
- 한국어 문서를 작성하거나 다듬을 때는 [korean-doc-style](.agents/skills/korean-doc-style/SKILL.md)도 함께 적용한다.

## 한 번에 한 가지씩 개발한다

- 사용자가 말한 문제를 해결하는 데 가장 효과가 클 것으로 판단되는 한 가지를 먼저 개발한다. 여러 개선점이 보이더라도 한꺼번에 설계하거나 구현하지 않는다. 사용자가 직접 결과를 경험하고 방향을 조정할 수 있는 단위로 작업한다.
- 아직 결정되지 않은 세부 사항을 임의로 구체화하지 않는다. 현재 문제를 해결하는 데 필요한 만큼만 설계하고, 이후의 기능과 세부 규칙은 실제 결과와 사용자 피드백을 바탕으로 정한다.
- 한 가지 개선을 구현하고 검증한 뒤에는 사용자가 결과를 확인할 수 있도록 한다. 사용자가 다음 단계까지 명시적으로 요청하지 않았다면 후속 개선을 미리 구현하지 않는다.
