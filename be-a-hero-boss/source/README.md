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

패링 판정 시간을 바꾸려면 `src/sim/core.js`를 직접 수정합니다. 패링에 성공했을 때 보이는 효과는 `src/view/`에서 다룹니다.

| 위치              | 역할                                                          |
| ----------------- | ------------------------------------------------------------- |
| `src/main.js`     | 전투와 입력, 화면, 소리를 연결합니다.                         |
| `src/sim/`        | 전투 규칙을 적용하고 화면에 전달할 상태를 계산합니다.         |
| `src/view/`       | 전투 상태를 읽어 캐릭터와 무대, 효과를 그립니다.              |
| `src/controls.js` | 키보드, 마우스, 터치 입력을 처리합니다.                       |
| `src/hud.js`      | 체력바와 안내 문구, 시작 화면과 결과 화면을 표시합니다.       |
| `src/sound.js`    | 효과음을 재생합니다.                                          |
| `assets/`         | 모델과 텍스처, 조명 값이 들어 있습니다.                       |
| `vendor/`         | `npm run vendor`로 준비한 GameKit과 three.js가 들어 있습니다. |

## 변경 사항 확인

`npm run lint`로 코드와 서식을 검사합니다. 연출을 바꿀 때는 [보스의 공격 준비 장면](http://localhost:5180/?debug=1&scene=boss&pattern=cross&state=windup&progress=0.6&phase=2&tick=20)을 같은 주소로 열어 전후를 비교하세요.

실제 플레이에서는 이펙트가 공격 예고를 가리지 않는지, 판정과 효과음이 같은 순간에 나오는지 살핍니다. [조작](../README.md#조작법)을 바꿨다면 이동하면서 공격하거나 두 손가락 중 한쪽만 떼어 보세요. 콘솔에서 `bearoStatus()`를 호출하면 전투 상태와 렌더링 통계를 확인할 수 있습니다.

전투 녹화 파일이 있다면 `npm run check -- <녹화 파일 경로>`로 기록한 상태와 현재 실행 결과를 비교할 수 있습니다.

## 빌드와 자산 갱신

[GitHub Actions](../../.github/workflows/pages.yml)는 PR에서 린트와 전투 코드 구문을 검사합니다. `main`에 병합하면 검사 후 의존성을 준비하고 게임을 빌드해 `dist/`만 [GitHub Pages](https://openbaeseongjin.github.io/com2us-comon/)에 게시합니다. 첫 화면은 `dist/index.html`입니다.

- `npm run build`는 웹 서버에 올릴 파일을 `dist/`에 만듭니다.
- `npm run build:single`은 코드와 모델을 `release/BE-A-HERO-보스전.html` 한 파일에 담습니다. 이 파일만 옮겨도 더블클릭으로 실행할 수 있습니다.
- `npm run export -- <Unity의 Assets/Bearo 폴더>`는 해당 폴더에서 모델을 다시 가져올 때 사용합니다.
