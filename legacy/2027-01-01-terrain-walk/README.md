# 2027년 1월 1일 · 마왕성으로

[목업 실행](Terrain-Walk.html) · [마을에서 본 마왕성](Terrain-Walk-preview.png) · [마을 밖의 검은 암릉](Terrain-Walk-ridge.jpg) · [강변 사냥터](Terrain-Walk-hunt.png) · [성문 오르막](Terrain-Walk-approach.png)

시드 4721로 잿빛 마을에서 출발한다. 마왕성 옛길과 강변 오솔길이 검은 암릉에서 만난다. 1은 마을, 2는 사냥터, 3은 성문 앞 오르막으로 이동한다. 전투와 파밍은 아직 없는 시점이다. [조작과 빌드 방법](Terrain-Walk/README.md)을 참고한다.

| 기록 | Git 태그 | 내용 |
|---|---|---|
| 본편 | `legacy/be-a-hero-v0.19.0-20270101` | v0.19.0 · 7e3b7d0 · [본편 실행](../../be-a-hero-boss/be-a-hero-boss.html) |
| 마왕성 목업 | `legacy/terrain-walk-20270101` | 같은 본편과 이 폴더의 실행 파일·소스·화면 |

## 별도 폴더에 다시 꺼내기

프로젝트 저장소에서 아래 명령을 실행한다. 대상 폴더가 이미 있다면 새 이름을 쓴다. 현재 작업 폴더와 main은 바뀌지 않는다.

```powershell
git worktree add --detach ../terrain-walk-review legacy/terrain-walk-20270101
```

복원한 폴더의 `legacy/2027-01-01-terrain-walk/Terrain-Walk.html`을 Chrome이나 Edge로 열면 된다. 보관본을 그대로 두려면 수정이나 재빌드는 복원한 사본에서 진행한다.
