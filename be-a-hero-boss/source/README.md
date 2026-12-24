# BE A HERO · 보스전 HTML 판

Unity 판의 첫 보스전을 브라우저에서 플레이합니다. three.js로 그리고, 전투 실행·입력·소리·저장·성능 측정에는 [bloom-gamekit](https://github.com/byh-playground/bloom-gamekit) 0.73.0을 씁니다.

## 실행

`실행.cmd`를 두 번 누릅니다(Node.js 22 이상 필요). 처음 한 번은 게임킷과 three.js를 인터넷에서 받습니다. 명령으로는 `npm ci`, `npm run vendor`, `npm start` 후 <http://localhost:5180/>을 엽니다. 브라우저 보안 때문에 `index.html`을 직접 두 번 눌러서는 열리지 않습니다.

| 조작     | 키보드·마우스        | 터치             |
| -------- | -------------------- | ---------------- |
| 이동     | WASD, 방향키         | 왼쪽을 끌기      |
| 조준     | 마우스               | 파수꾼 자동 조준 |
| 베기     | 좌클릭               | 베기             |
| 강공격   | Shift + 좌클릭       | 강공격           |
| 패링     | 우클릭, F            | 패링             |
| 회피     | Space                | 회피             |
| 일시정지 | P, Esc               | 일시정지         |
| 소리     | M                    | 소리 끄기        |
| 시험용   | K (보스 즉시 클리어) | 없음             |

`npm run build:single`을 실행하면 두 번 눌러 바로 열리는 HTML 파일 하나가 `release/`에 생깁니다. 모델과 코드가 모두 들어 있어 이 파일만 옮겨도 됩니다.

## 구조

| 위치              | 맡은 일                                                                      |
| ----------------- | ---------------------------------------------------------------------------- |
| `src/sim/`        | 전투. 별도 스레드(Worker)에서 1초에 120번 계산합니다                         |
| `src/sim/core.js` | 원본 전투 규칙 그대로. 여기서 고치지 않고 `tools/sync-core.mjs`로 가져옵니다 |
| `src/view/`       | 화면. 전투 상태를 읽기만 합니다                                              |
| `src/controls.js` | 키보드·마우스·터치                                                           |
| `src/hud.js`      | 체력바, 안내 글자, 시작·결과 화면                                            |
| `src/sound.js`    | 효과음                                                                       |
| `assets/`         | Unity 프로젝트에서 내보낸 모델, 질감, 조명 값                                |
| `vendor/`         | `npm run vendor`로 받는 게임킷과 three.js. 저장소에는 넣지 않습니다          |

기준과 확인할 경우는 [docs/spec.md](docs/spec.md)에 있습니다.

## 명령

```powershell
npm run check -- <원본 core.js> <parity.txt>   # 전투가 원본과 같은지
npm run lint                                  # 코드 검사
npm run build                                 # dist/에 배포 묶음 만들기
npm run build:single                          # release/에 HTML 파일 하나로 만들기
npm run export -- <Unity의 Assets/Bearo 폴더>  # 모델 다시 가져오기
npm run vendor                                # 게임킷과 three.js 다시 받기
```

고정 장면은 `?debug=1&scene=boss&pattern=cross&state=windup&progress=0.6&phase=2&tick=20`처럼 엽니다. 같은 주소는 늘 같은 그림을 그립니다. 플레이 중 성능은 콘솔에서 `bearoStatus()`로 봅니다.

## Unity 판과 다른 점

- 화면 공간 주변광 차폐(SSAO)가 없어 구석의 그늘이 조금 옅습니다.
- 그림자는 한 장(2048)입니다. Unity는 거리별로 네 장을 씁니다.
- 게임킷 저장소에 라이선스 표시가 없어 원본 코드를 이 저장소에 넣지 않고 내려받게 했습니다. 공개 배포 전에 사용 허락을 확인해야 합니다.
