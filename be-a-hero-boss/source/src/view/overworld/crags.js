import * as T from 'three';
// Fractured tilted slabs on the spurs, with smaller scree at their feet.
export function escarpment(w, fog) {
    const vertices = [],
        colors = [];
    function point(v, light, tint) {
        vertices.push(...v);
        colors.push(light * tint * 0.91, light * tint * 0.85, light * tint * 1.07);
    }
    function face(a, b, c, m) {
        const v = new T.Vector3(...b).sub(new T.Vector3(...a)),
            u = new T.Vector3(...c).sub(new T.Vector3(...a));
        const n = v.cross(u).normalize(),
            l = 0.32 + 0.16 * n.y - 0.14 * n.x - 0.055 * n.z;
        point(a, l, m);
        point(b, l, m);
        point(c, l, m);
    }
    for (const { x, y, z, r, h, lean, a, k, tint, rand } of w.journey.rocks) {
        const rings = [[], [], []];
        let n = 0;
        for (let i = 0; i < 6; i++) {
            const phi = a + i * 1.047198,
                s = Math.sin(phi),
                t = Math.cos(phi),
                rad = r * (0.75 + 0.36 * rand[n++]);
            rings[0].push([x + t * rad * 1.35, y - Math.max(13, h * 1.25), z + s * rad * 1.35]);
            rings[1].push([x + t * rad + lean * h * 0.4, y + h * (0.52 + 0.2 * rand[n++]), z + s * rad]);
            rings[2].push([
                x + t * rad * k * 0.5 + lean * h,
                y + h * (0.79 + 0.19 * rand[n++] + t * 0.15),
                z + s * rad * k * 0.57,
            ]);
        }
        for (let i = 0; i < 6; i++) {
            const j = (i + 1) % 6;
            for (let l = 0; l < 2; l++) {
                const a = rings[l],
                    b = rings[l + 1];
                face(a[i], b[i], a[j], tint);
                face(a[j], b[i], b[j], tint);
            }
            face(rings[2][j], rings[2][i], [x + lean * h, y + h * 1.04, z], tint * 1.12);
        }
    }
    const geo = new T.BufferGeometry();
    geo.setAttribute('position', new T.Float32BufferAttribute(vertices, 3));
    geo.setAttribute('color', new T.Float32BufferAttribute(colors, 3));
    return new T.Mesh(
        geo,
        new T.ShaderMaterial({
            side: T.DoubleSide,
            vertexColors: true,
            vertexShader: `varying vec3 rgb,wp;void main(){rgb=color;wp=position;gl_Position=projectionMatrix*viewMatrix*vec4(position,1.);}`,
            fragmentShader: `varying vec3 rgb,wp;${fog}
 void main(){vec3 d=wp-cameraPosition;vec3 col=rgb+vec3(.026)*sin(.44*wp.y+.16*wp.x+.11*wp.z);gl_FragColor=vec4(air(col,d*.73),1.);}`,
        }),
    );
}
