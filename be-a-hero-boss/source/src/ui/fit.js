/** 창 크기에 맞춰 3D 화면과 글자의 단위를 정합니다. 원본 화면은 높이를 1080칸으로 나눠 그립니다. */
export function fitScreen(stage) {
    const resize = () => {
        stage.setSize(innerWidth, innerHeight, devicePixelRatio);
        // 작은 화면에서는 글자를 읽을 만큼 키웁니다.
        const UNIT = Math.max(innerHeight / 1080, Math.min(innerWidth, innerHeight) < 500 ? 0.6 : 0.55);
        document.documentElement.style.setProperty('--u', `${UNIT}px`);
    };
    addEventListener('resize', resize, { signal: stage.signal });
    resize();
}
