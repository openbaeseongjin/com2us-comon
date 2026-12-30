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

## 파수꾼의 옆걸음과 뒷걸음

`node tools/train-motion.mjs --warden-gait`로 기존 파수꾼 모델에 좌우 옆걸음과 양쪽 대각선 뒷걸음만 다시 학습합니다. 저장소에 포함된 Walking_B의 보행에서 골반을 회전하고 뒷걸음의 발 디딤 순서를 뒤집습니다. 상체에는 기존 양손검 자세를 유지합니다. [화면](../../src/view/battle-motion.js)은 물리 계산을 마친 몸의 이동 방향을 기준으로 보행 모델을 선택합니다. [자세 검사](../check-physical-pose.mjs)에서 다섯 방향의 이동과 상체 조준을 확인합니다.

## 검술과 파수꾼 패턴

[Kay Lousberg의 KayKit Adventurers 1.0](https://github.com/KayKit-Game-Assets/KayKit-Character-Pack-Adventures-1.0/tree/672074b73ba276876a19e8816ecdc5241817ab47)에서 [CC0](https://github.com/KayKit-Game-Assets/KayKit-Character-Pack-Adventures-1.0/blob/672074b73ba276876a19e8816ecdc5241817ab47/LICENSE.txt)로 배포한 [Knight.glb](https://github.com/KayKit-Game-Assets/KayKit-Character-Pack-Adventures-1.0/blob/672074b73ba276876a19e8816ecdc5241817ab47/addons/kaykit_character_pack_adventures/Characters/gltf/Knight.glb)의 관절과 검을 쥐는 지점의 회전을 `kaykit.json.gz`에 담았습니다. 이 파일이 있어 일반 학습에는 다운로드가 필요 없습니다. 다시 추출할 때는 원본을 `artifacts/Knight.glb`에 두고 `node tools/motion/import-kaykit.mjs artifacts/Knight.glb`를 실행합니다.

[attacks.mjs](attacks.mjs)에서 공격 판정 시간에 맞춰 각 동작의 구간을 지정합니다. 양손 동작은 두 팔 길이에 맞게 손잡이를 잡을 위치를 계산합니다. 용사의 패링은 앞서 소개한 KinemIQ의 검 방어 자세를 사용합니다.

| 기술                              | 외부 동작 활용                                      |
| --------------------------------- | --------------------------------------------------- |
| 평타와 내려베기, 찌르기           | 한손 수평·대각 베기, 찌르기, 내려베기               |
| 회전·역회전, 풀스윙               | 양손 회전의 정방향·역방향, 큰 회전 베기             |
| 관통, 올려베기와 추가타           | 양손 찌르기, 양손 내려베기의 역방향과 공중 내려찍기 |
| 공중기                            | 양손 내려베기·횡베기, 한손 대각 베기                |
| 파수꾼의 전방 베기·돌진·잿불 낙인 | 양손 횡베기·찌르기·내려찍기                         |
| 파수꾼의 충격파·십자 베기·경직    | 주문 시전 역방향, 양손 회전 베기, 피격 반응         |

## 이동과 정지

파수꾼의 보행은 KayKit의 `Walking_B` 하체와 `2H_Melee_Idle` 상체를 결합합니다. 첫 자세도 같은 대검 대기 자세를 기준으로 삼아 전투에 들어갈 때 검이 반대편에서 날아오지 않도록 했습니다. 용사는 조깅 동작에 검을 든 대기 자세를 섞어 오른팔이 흔들리는 폭을 줄입니다.

두 캐릭터 모두 걷기·달리기와 대기를 학습할 때 마지막 표본과 첫 표본을 이어서 다듬습니다. 타격 시점이 정해진 공격이나 피격에는 이 처리를 적용하지 않습니다.

## 결과 확인

기술은 전투 규칙이 선택합니다. 선택된 기술마다 GameKit의 자세 진행망과 복원망을 학습하고 Rapier를 60Hz로 구동해 세 가지 구동 설정을 비교합니다. 콘솔의 `rms`는 학습 궤적과 복원된 강체 중심 사이의 평균 제곱근 오차(m), `peak`는 프레임별 오차 중 최댓값입니다. 학습 자료에 대한 복원 검사이므로 실제 전투에서 다른 자세로부터 전환할 때 생기는 오차는 별도로 확인해야 합니다.

## 무기별 목표 자세 재학습

[다섯 무기 학습기](../train-weapon.py)는 위의 용사·파수꾼 전신 학습과 별개입니다. [가중치](../../src/sim/weapon-weights.generated.js)가 저장소에 있어 게임 실행과 빌드에는 재학습이 필요 없습니다.

동일한 학습을 재현하려면 별도로 보관한 `teacher5.json`이 필요합니다. 파일의 SHA-256을 가중치 파일 첫 줄과 비교하세요. 원본 영상과 학습 입력은 공개 저장소에 포함하지 않습니다. 로컬에 보관할 때는 Git에서 제외되는 `be-a-hero-boss/source/artifacts/teacher5.json`을 사용합니다. 새로 복제한 저장소에는 이 파일이 없습니다.

- 기존 입력은 한손검과 방패, 양손검, 창, 도끼, 망치 순입니다. 각각 178, 99, 81, 38, 35프레임입니다.
- 한 프레임은 45개 수치입니다. 앞의 세 벡터는 손잡이 위치, 자루 방향, 타격면 방향입니다. 뒤에는 관절과 보조 손 위치가 이어집니다.
- Python에 NumPy와 SciPy를 설치하고 `be-a-hero-boss/source`에서 `python tools/train-weapon.py <학습 입력 경로>`를 실행합니다. 출력은 기존 가중치를 덮어씁니다.
- 새 동작의 길이나 타격 시점이 달라지면 [동작별 샘플 구간](../../src/sim/weapon-target.js)도 확인하세요. 여러 기술이 같은 무기 동작을 공유하므로 [60개 공격의 접촉 검사](../check-weapon-motion.mjs)와 함께 확인합니다.
