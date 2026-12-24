# BE A HERO · 보스전 (HTML)

첫 보스 '잿빛 파수꾼'과 싸우는 3D 보스전입니다. 설치 없이 브라우저에서 바로 실행됩니다.

## 실행

1. [be-a-hero-boss.html](be-a-hero-boss.html)을 열고 오른쪽 위의 **Download raw file** 버튼으로 내려받습니다.
2. 내려받은 파일을 두 번 누릅니다. Chrome이나 Edge 최신 버전을 권합니다.

| 조작     | 키보드·마우스        | 터치             |
| -------- | -------------------- | ---------------- |
| 이동     | WASD, 방향키         | 왼쪽을 끌기      |
| 조준     | 마우스               | 보스 자동 조준   |
| 베기     | 좌클릭               | 베기             |
| 강공격   | Shift + 좌클릭       | 강공격           |
| 패링     | 우클릭, F            | 패링             |
| 회피     | Space                | 회피             |
| 일시정지 | P, Esc               | 일시정지         |
| 소리     | M                    | 소리 끄기        |
| 시험용   | K (보스 즉시 클리어) | 없음             |

노란 공격은 패링할 수 있고, 붉은 공격은 피해야 합니다. 한 번 맞으면 죽습니다.

## 소스

[source](source/) 폴더에 있습니다. Node.js 22 이상을 설치하고 `실행.cmd`를 두 번 누르면 필요한 파일을 받은 뒤 열립니다. 구조와 명령은 [source/README.md](source/README.md)에 있습니다.

## 사용한 것

- [three.js](https://github.com/mrdoob/three.js) 0.186.1 (MIT)
- [bloom-gamekit](https://github.com/byh-playground/bloom-gamekit) 0.73.0
