// 게임이 읽는 파일의 주소입니다. 파일 하나짜리 판(tools/build-single.mjs)은 이 모듈만 바꿔 끼웁니다.
const ROOT = new URL('../', import.meta.url);

/** @param {string} name 프로젝트 폴더 기준 경로 */
export const fileUrl = (name) => new URL(name, ROOT).href;
