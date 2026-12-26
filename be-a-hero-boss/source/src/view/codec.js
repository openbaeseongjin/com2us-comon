// 모델 파일의 숫자 묶음을 줄이고 푸는 규칙입니다. 만들 때(tools)와 읽을 때(게임)가 이 파일 하나를 함께 씁니다.
// 이웃한 정점은 값이 비슷하므로 차이만 남기고, 낮은 바이트와 높은 바이트를 따로 모아 압축이 잘 되게 합니다.

/** @param {Uint16Array} values stride개씩 한 묶음인 값 */
export function packShorts(values, stride) {
    const OUT = new Uint8Array(values.length * 2);
    for (let i = 0; i < values.length; i++) {
        const DELTA = (values[i] - (i < stride ? 0 : values[i - stride])) & 0xffff;
        // 작은 음수도 작은 수가 되도록 부호를 맨 아래 비트로 옮깁니다.
        const FOLDED = ((DELTA << 1) ^ (DELTA & 0x8000 ? 0xffff : 0)) & 0xffff;
        const AT = (i % stride) * (values.length / stride) + Math.floor(i / stride);
        OUT[AT] = FOLDED & 255;
        OUT[values.length + AT] = FOLDED >> 8;
    }
    return OUT;
}

export function unpackShorts(bytes, stride) {
    const COUNT = bytes.length / 2;
    const ROWS = COUNT / stride;
    const OUT = new Uint16Array(COUNT);
    for (let k = 0; k < stride; k++) {
        let value = 0;
        for (let row = 0; row < ROWS; row++) {
            const AT = k * ROWS + row;
            const FOLDED = bytes[AT] | (bytes[COUNT + AT] << 8);
            value = (value + ((FOLDED >> 1) ^ (FOLDED & 1 ? 0xffff : 0))) & 0xffff;
            OUT[row * stride + k] = value;
        }
    }
    return OUT;
}

/** 단위 벡터를 팔면체에 펼쳐 두 수(-1~1)로 적습니다. */
export function foldNormal(x, y, z) {
    const SUM = Math.abs(x) + Math.abs(y) + Math.abs(z) || 1;
    const [U, V] = [x / SUM, y / SUM];
    return z >= 0 ? [U, V] : [(1 - Math.abs(V)) * (U < 0 ? -1 : 1), (1 - Math.abs(U)) * (V < 0 ? -1 : 1)];
}

export function unfoldNormalInto(out, at, u, v) {
    const Z = 1 - Math.abs(u) - Math.abs(v);
    const BACK = Math.max(0, -Z);
    const [X, Y] = [u + (u < 0 ? BACK : -BACK), v + (v < 0 ? BACK : -BACK)];
    const LENGTH = Math.hypot(X, Y, Z) || 1;
    out[at] = X / LENGTH;
    out[at + 1] = Y / LENGTH;
    out[at + 2] = Z / LENGTH;
}
