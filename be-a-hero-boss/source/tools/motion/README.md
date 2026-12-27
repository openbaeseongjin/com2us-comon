# 전투 동작 학습

`be-a-hero-boss/source/`에서 `npm ci`와 `npm run vendor`를 마친 뒤 `node tools/train-motion.mjs`를 실행합니다. 학습 결과는 용사 `assets/knight.json.gz`와 파수꾼 `assets/warden.json.gz`에 저장합니다.

## 학습에 쓰는 동작

`retargeted.json.gz`는 [KinemIQ Free Animations v1.0](https://github.com/Kinemiq/free-game-animations/releases/tag/v1.0)의 Quaternius 원작 동작을 용사의 관절에 맞춘 자료입니다. [CC0 1.0](https://creativecommons.org/publicdomain/zero/1.0/) 배포본 `KinemIQ_Free_Animations_CC0_GLB.zip`에서 아래 동작만 변환했습니다. 원본의 손가락 방향으로 검의 각도를 추정했고, 제자리 점프에 덧붙였던 비교용 도약 높이는 제거했습니다.

| 동작        | GLB 파일명                                                   |
| ----------- | ------------------------------------------------------------ |
| 검술        | Sword_slash, Block_with_the_sword, Idle_with_a_sword         |
| 이동        | Run_jog_forwards, Dodge_roll                                 |
| 점프        | Jump_take_off, Jump_in_the_air, Jump_landing                 |
| 피격과 회복 | Hit_to_the_chest, Hit_knockback, Move_get_up_from_the_ground |

각 동작의 `seconds`는 재생 시간이고 `frames`는 60Hz로 표본화한 자세 배열입니다. 한 자세에는 루트 위치와 용사 관절 순서의 로컬 회전 쿼터니언 16개가 들어 있습니다. 학습할 때는 캐릭터마다 뼈 길이와 캡슐 위치를 다시 계산합니다. 수평 이동과 도약 높이는 게임이 담당하므로 자세에 합산하지 않습니다.

전투 고유 기술은 `teacher.mjs`에서 게임의 자세 계산 코드로 생성합니다. 용사는 평타 4개, 지상 스매시 7개, 공중기 3개와 패링을 학습합니다. 올려베기 뒤의 추가타는 공중 내려찍기를 씁니다. 파수꾼은 5개 패턴 각각의 준비·발동·회복 동작과 패링당한 뒤의 경직을 학습합니다.

## 결과 확인

기술은 전투 규칙이 선택합니다. 선택된 기술마다 GameKit의 자세 진행망과 복원망을 학습하고 Rapier를 60Hz로 구동해 세 가지 구동 설정을 비교합니다. 콘솔의 `rms`는 학습 궤적과 복원된 강체 중심 사이의 평균 제곱근 오차(m), `peak`는 프레임별 오차 중 최댓값입니다. 학습 자료에 대한 복원 검사이므로 실제 전투에서 다른 자세로부터 전환할 때 생기는 오차는 별도로 확인해야 합니다.
