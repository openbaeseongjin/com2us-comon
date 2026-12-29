# BE A HERO 개발 인계

**혼자 시작하면 AI 세 명과 파수꾼을 먼저 쓰러뜨리는 경쟁을 끝까지 할 수 있다.** 새 대화에서 작업을 이어갈 때 먼저 `git status -sb`와 원격 `main`을 확인한다. 합의된 목표는 [PRD](docs/prd/match.md), 남은 작업과 우선순위는 [TODO](TODO.md)에서 확인한다.

## 지금 어디까지 플레이할 수 있나

[공개 빌드](https://openbaeseongjin.github.io/com2us-comon/)에서 **혼자 시작**을 고른다. [마을 출구](be-a-hero-boss/README.md#걸어서-이동하기)에 멈춰 사냥터를 오가며 재료를 모으거나 곧바로 북문으로 간다. 파수꾼과 싸우는 동안 다른 용사들은 사냥을 계속하거나 [분신으로 개입한다](be-a-hero-boss/README.md#분신으로-개입하기).

| 이어갈 부분 | 현재 구현과 경계                                                                                                                                                                                                                                                                                            |
| ----------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 성장        | [맨손](docs/prd/combat.md#맨손으로-어떻게-싸울까)으로 출발한다. [대장간](be-a-hero-boss/README.md#대장간과-장비)에서 무기 다섯 종류를 각각 제작한다. [무기별 완주 시간](be-a-hero-boss/source/docs/match-balance.md)은 마을 왕복과 제작 시간을 포함한다.                                                    |
| 사망        | 재료와 제작 장비, 강화 단계, 보물 효과를 잃는다. 지름길이나 보물을 개방하며 상위 재료는 아직 열리지 않는다.                                                                                                                                                                                                 |
| 경쟁        | [AI 용사](be-a-hero-boss/source/src/sim/village-ai.js)도 직접 북문으로 가서 [무기별로 싸운다](be-a-hero-boss/source/src/sim/boss-ai.js). [경쟁 검사](be-a-hero-boss/source/tools/check-competition.mjs)는 무조작 패배와 승리 직전 재생을 확인한다. AI도 분신으로 개입하고 도전할 때는 분신의 공격을 피한다. |
| 분신        | [개입과 복귀](be-a-hero-boss/source/README.md#분신의-개입과-복귀를-수정할-때)는 도전자와 같은 전투에서 처리한다. [장비 헌납과 기여자 전리품 분배](TODO.md#6-마왕전-개입)는 남아 있다.                                                                                                                       |
| 온라인      | [4인 메시](be-a-hero-boss/source/README.md#4인-매칭-실행)와 AI 인계가 동작한다. 공개 페이지에서 인터넷 매칭을 하려면 별도로 운영하는 WSS 주소가 필요하다.                                                                                                                                                   |

## 다음 변경을 어디에 붙이나

맨손의 [무기 ID](be-a-hero-boss/source/src/sim/gear.js)는 `UNARMED`(5)이고 단축키는 **0**이다. 단축키 **5**는 망치다. 맨손은 장비 목록에 들어가지 않으며 새 용사는 항상 맨손으로 시작한다.

[단일 시뮬레이션 원칙](docs/prd/simulation.md)에 따라 새 규칙은 게임 쪽에 한 번 등록한다. [사냥터 예제](be-a-hero-boss/source/tools/fixtures/README.md)는 새 콘텐츠가 롤백으로 되돌아가는지 확인하는 테스트다. 실제 사냥터는 [월드 지도와 사냥 규칙](be-a-hero-boss/source/README.md#사냥터를-수정할-때)에 있다.

[개발 안내](be-a-hero-boss/source/README.md)대로 설치한 뒤 `be-a-hero-boss/source`에서 `npm run check:session`을 실행한다. 전투를 수정할 때는 [목표 자세와 강체 접촉](be-a-hero-boss/source/README.md#전투에서-무엇을-물리로-계산하나)을 함께 확인한다. [무기 재학습](be-a-hero-boss/source/tools/motion/README.md#무기별-목표-자세-재학습)에는 별도 입력 자료가 필요하다.
