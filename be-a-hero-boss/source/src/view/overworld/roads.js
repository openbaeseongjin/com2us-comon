import * as T from 'three';
export function roadUniforms(w) {
    const q = w.journey;
    const road = new T.DataTexture(q.samples, 2048, 1, T.RGBAFormat, T.FloatType);
    road.needsUpdate = true;
    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = 768;
    const c = canvas.getContext('2d');
    c.fillStyle = '#fff';
    c.fillRect(0, 0, 768, 768);
    c.setTransform(6, 0, 0, 6, 384, 528);
    for (const { x, z, w: width, d } of q.blocks) {
        const s = width > 3 ? 3.8 : 1.13,
            xx = x - width * 0.5,
            zz = z - d * 0.5;
        c.fillStyle = '#12122076';
        c.beginPath();
        c.moveTo(xx, zz);
        c.lineTo(xx + width, zz);
        c.lineTo(xx + width + s, zz + s * 0.9);
        c.lineTo(xx + width + s, zz + d + s * 0.9);
        c.lineTo(xx + s, zz + d + s * 0.9);
        c.lineTo(xx, zz + d);
        c.fill();
    }
    const shade = new T.CanvasTexture(canvas);
    shade.flipY = false;
    return {
        pathData: { value: road },
        townShade: { value: shade },
        village: {
            value: new T.Vector4(q.origin.x, q.origin.z, Math.sin(q.yaw), Math.cos(q.yaw)),
        },
        gate: { value: new T.Vector2(q.castle.x, q.castle.z) },
    };
}
export const roadHeader = `
uniform sampler2D pathData,townShade;
uniform vec4 village;
uniform vec2 gate;
`;
export const roadSurface = `
 vec2 offsetV=wp.xz-village.xy;
 float station=-offsetV.y;
 vec2 town=vec2(dot(offsetV,village.wz),dot(offsetV,vec2(-village.z,village.w)));
 float yard=1.-smoothstep(0.,6.,max(abs(town.x)-28.,abs(town.y+26.)-44.));
 float plaza=1.-smoothstep(0.,11.,max(abs(wp.x-gate.x)-96.,abs(wp.z-gate.y)-75.));
 if(station>-16. && station<965. || yard+plaza>.0){
  float u=clamp(station,0.,950.)+32.;
  int i=int(u);
  vec4 lanes=mix(texelFetch(pathData,ivec2(i,0),0),texelFetch(pathData,ivec2(i+1,0),0),fract(u));
  vec2 crossRoad=abs(wp.xx-lanes.xy)*lanes.zw;
  float lane=min(crossRoad.x,crossRoad.y);
  float width=mix(2.55,1.82,step(crossRoad.y+.03,crossRoad.x));
  width+=1.21*yard+1.6*smoothstep(835.,924.,station);
  float grit2=texture2D(noise,wp.xz*.007).r-.5;
  float breakup=grit2*.51+(leaves-.5)*.89+(grit-.5)*.35;
  float tracks=(1.-smoothstep(.09,.28,abs(lane-.81+breakup*.29)))*.084;
  float strip=1.-smoothstep(width-.47,width+.52,lane+breakup);
  vec2 paver=town*vec2(2.3,3.3);
  paver.x+=.5*mod(floor(paver.y),2.);
  vec2 seamP=abs(fract(paver)-.5);
  float rim=smoothstep(.4,.5,max(seamP.x,seamP.y));
  float cobble=(texture2D(noise,(floor(paver)+.5)/256.).r-.5)*.095-rim*.08;
  float street=mix(cobble,0.,smoothstep(12.,65.,d));
  vec3 dust=vec3(.73,.584,.397)+.6*n+.09*grit2-tracks;
  dust=mix(dust,vec3(.68,.591,.485)+street+.65*n,yard);
  dust=mix(dust,vec3(.43,.367,.36)+street+n,smoothstep(622.,865.,station));
  float tone=.67+.42*tint.g;
  rgb=mix(rgb,dust*tone,max(max(yard*.9,plaza),strip));
  if(yard>.0)rgb*=texture2D(townShade,(town+vec2(64.,88.))/128.).r;
 }
`;
