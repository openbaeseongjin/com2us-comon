# BE A HERO · 개발 안내

이 폴더에서 HTML 게임을 개발합니다. 화면은 [three.js](https://github.com/mrdoob/three.js)로 그리고 전투 실행, 입력, 소리, 저장, 성능 측정에는 [BLOOM GameKit](https://github.com/byh-playground/bloom-gamekit)을 사용합니다.

## 개발 서버 실행

Node.js 22 이상을 설치하세요. Windows에서는 `실행.cmd`를 더블클릭하면 됩니다. 처음 실행할 때는 인터넷 연결이 필요합니다.

터미널을 쓴다면 이 폴더에서 다음 명령을 실행하세요.

```powershell
npm ci
npm run vendor
npm start
```

브라우저에서 <http://localhost:5180/>을 엽니다. 소스의 `index.html`을 직접 열면 브라우저 보안 정책 때문에 모듈을 불러올 수 없습니다.

## 코드 구조

게임은 네 장면을 오갑니다. 오프닝에서 마을로 들어가고, 마을 북문을 지나면 보스전이 시작됩니다. 쓰러지면 묘지에 이름을 남긴 채 마을로 돌아오며, 이기면 왕좌까지 걷는 엔딩으로 이어집니다. 장면을 옮기는 일은 `src/main.js`가 맡습니다.

보스전은 50ms마다 입력과 전투 규칙을 한 번 계산합니다(20Hz). 한 틱 안에서 Rapier 3D가 1/60초씩 세 번 움직임을 계산합니다. 화면은 최근 위치와 높이, 동작 진행도를 보간해 초당 60프레임을 목표로 그립니다.

몸통 충돌과 중력, 착지는 `src/sim/physics.js`가 맡습니다. 검이 닿는 범위와 패링 시간은 `src/sim/core.js`에서 판정하고, 성공했을 때 보이는 효과는 `src/view/`에서 다룹니다.

보스전에서 기술을 선택하면 [동작 신경망](tools/motion/README.md)이 용사와 파수꾼의 관절을 구동합니다. `src/view/battle-motion.js`는 60Hz로 두 골격을 계산합니다. 피격으로 밀려나는 거리와 무적 시간은 전투 실행부가 정하므로 화면 속도에 따라 판정이 바뀌지 않습니다. 브라우저 콘솔에서 `bearoStatus().motion`을 실행하면 두 캐릭터의 현재 동작을 확인할 수 있습니다.

| 위치              | 역할                                                                            |
| ----------------- | ------------------------------------------------------------------------------- |
| `src/main.js`     | 자료를 읽고 오프닝, 마을, 보스전, 엔딩을 차례로 잇습니다.                       |
| `src/modes/`      | 장면마다 입력을 받아 다음에 무엇을 할지 정합니다.                               |
| `src/scenes/`     | 카메라와 인물을 움직입니다. 오프닝은 `intro.js`, 엔딩은 `ending.js`에 있습니다. |
| `src/sim/`        | 전투 규칙과 마을에서 걷는 규칙을 계산합니다.                                    |
| `src/view/`       | 캐릭터와 무대, 조명, 효과를 그립니다.                                           |
| `src/ui/`         | 체력바, 마을 안내판, 자막과 제목을 표시합니다.                                  |
| `src/records.js`  | 이름과 무덤, 영웅 기록을 브라우저에 저장합니다.                                 |
| `src/controls.js` | 키보드, 마우스, 터치 입력을 처리합니다.                                         |
| `src/sound.js`    | 효과음과 음악을 재생합니다.                                                     |
| `assets/`         | 모델과 텍스처, 조명 값, 음악이 들어 있습니다.                                   |
| `vendor/`         | `npm run vendor`로 준비한 GameKit, three.js, Rapier 3D가 들어 있습니다.         |

## 변경 사항 확인

`npm run lint`로 코드와 서식을 검사합니다. 연출을 바꿀 때는 [보스의 공격 준비 장면](http://localhost:5180/?debug=1&scene=boss&pattern=cross&state=windup&progress=0.6&phase=2&tick=20)을 같은 주소로 열어 전후를 비교하세요. 다른 장면도 주소로 바로 열 수 있습니다. 오프닝과 엔딩의 `tick`은 30이 1초입니다.

- [마을에 석상이 선 모습](http://localhost:5180/?debug=1&scene=village&graves=9&champion=1)
- [오프닝 25초](http://localhost:5180/?debug=1&scene=intro&tick=750)
- [엔딩 40초](http://localhost:5180/?debug=1&scene=ending&tick=1200)

실제 플레이에서는 이펙트가 공격 예고를 가리지 않는지, 판정과 효과음이 같은 순간에 나오는지 살핍니다. [조작](../README.md#조작법)을 바꿨다면 이동하면서 공격하거나 두 손가락 중 한쪽만 떼어 보세요. 콘솔에서 `bearoStatus()`를 호출하면 전투 상태와 렌더링 통계를 확인할 수 있습니다.

전투 녹화 파일이 있다면 `npm run check -- <녹화 파일 경로>`로 기록한 상태와 현재 실행 결과를 비교할 수 있습니다.

모션을 바꾸기 전에는 `npm run motion:reference`로 [검술 기준 동작](docs/sword-motion.md)을 기록할 수 있습니다.

## 빌드와 자산 갱신

[GitHub Actions](../../.github/workflows/pages.yml)는 PR에서 린트와 전투 코드 구문을 검사합니다. `main`에 병합하면 검사 후 의존성을 준비하고 게임을 빌드해 `dist/`만 [GitHub Pages](https://openbaeseongjin.github.io/com2us-comon/)에 게시합니다. 첫 화면은 `dist/index.html`입니다.

- `npm run build`는 웹 서버에 올릴 파일을 `dist/`에 만듭니다.
- `npm run build:single`은 코드와 모델, 음악을 `release/BE-A-HERO.html` 한 파일에 담습니다. 이 파일만 옮겨도 더블클릭으로 실행할 수 있습니다.
- `npm run export -- <Unity의 Assets/Bearo 폴더>`는 해당 폴더에서 모델을 다시 가져올 때 사용합니다.
- `npm run export:music -- <Unity의 Assets/Bearo 폴더>`는 음악 세 곡을 AAC로 다시 변환합니다. 이 컴퓨터에 설치된 Chrome이나 Edge의 인코더를 씁니다.
