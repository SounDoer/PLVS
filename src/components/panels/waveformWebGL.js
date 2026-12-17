import { panelOrientation } from "../../math/panelOrientation.js";
import { parseCssRgb } from "../../math/spectralWaveformMath.js";
import { CHART_FILL_OPACITY } from "../../lib/chartFill.js";
import { writeWaveformColumns } from "./waveformColumns.js";

const vertex = `#version 300 es
 precision highp float;
 uniform vec2 size;
 uniform vec3 lanes[64];
 uniform int vertical;
 flat out vec4 lane;
 void main(){
  vec3 band=lanes[gl_InstanceID].zxy;
  lane=vec4(band,float(gl_InstanceID));
  int i=gl_VertexID;
  vec2 a=vec2(float(i%2),float(i/2));
  if(vertical==1)a.x=(band.x+a.x*band.y)/size.x;
  else a.y=(band.x+a.y*band.y)/size.y;
  gl_Position=vec4(a.x*2.-1.,1.-a.y*2.,0.,1.);
 }`;
const fragment = `#version 300 es
 precision highp float;
 precision highp int;
 uniform highp sampler2D columns;
 uniform vec2 size;
 uniform int vertical,rev;
 uniform float phase;
 uniform vec3 centroidColor;
 uniform vec3 style; // Envelope width, centroid width and body opacity in CSS space.
 uniform float timeScale;
 flat in vec4 lane;
 out vec4 frag;
 vec4 get(int j){
  if(j<0||j>=textureSize(columns,0).x)return vec4(-1.);
  return texelFetch(columns,ivec2(j,int(lane.w)),0);
 }
 float distanceTo(vec2 p,vec2 a,vec2 b){
  vec2 v=b-a;
  return length(p-a-v*clamp(dot(p-a,v)/max(dot(v,v),1e-6),0.,1.));
 }
 vec4 sampleStroke(vec4 a,vec4 b,float t,float y){
  if(a.w<0.)return vec4(0.);
  if(b.w<0.) { b=a; b.z=-1.; }
  a.xyz*=lane.z;
  b.xyz*=lane.z;
  vec2 point=vec2(t*timeScale,y);
  vec2 edge=mix(a.xy,b.xy,t);
  float dist=min(distanceTo(point,vec2(0.,a.x),vec2(timeScale,b.x)),distanceTo(point,vec2(0.,a.y),vec2(timeScale,b.y)));
  float aa=.5*(lane.z/lane.y);
  float cov=1.-smoothstep(style.x*.5-aa,style.x*.5+aa,dist);
  float fill=smoothstep(-aa,aa,min(y-edge.x,edge.y-y));
  float opacity=mix(fill*style.z,1.,cov);
  uint u=uint(a.w);
  vec3 color=vec3((u>>16)&255u,(u>>8)&255u,u&255u)/255.;
  float line=0.;
  if(a.z>=0.&&b.z>=0.)line=1.-smoothstep(style.y*.5-aa,style.y*.5+aa,distanceTo(point,vec2(0.,a.z),vec2(timeScale,b.z)));
  return mix(vec4(color*opacity,opacity),vec4(centroidColor,1.),line);
 }
 void main(){
  vec2 p=vec2(gl_FragCoord.x,size.y-gl_FragCoord.y);
  if(vertical==1)p=vec2(p.y,lane.x+lane.y-p.x);else p.y-=lane.x;
  if(rev==1)p.x=(vertical==1?size.y:size.x)-p.x;
  p.x+=phase;p.y*=lane.z/lane.y;
  // A single centre sample makes steep edges pulse together as phase advances.
  // Average premultiplied ink across the time pixel, spanning at most two segments.
  float left=p.x-.5;
  int j=int(floor(left));
  vec4 a=get(j),b=get(j+1),c=get(j+2);
  vec4 ink=vec4(0.);
  for(int i=0;i<4;i++){
   float t=fract(left)+(float(i)+.5)*.25;
   ink+=t<1.?sampleStroke(a,b,t,p.y):sampleStroke(b,c,t-1.,p.y);
  }
  frag=ink*.25;
 }`;

// The panel owns context loss, canvas replacement and scheduling. The renderer
// only consumes complete snapshots. No intermediate render target is needed.
export function createWaveformWebGL(canvas) {
  const gl = canvas.getContext("webgl2", {
    alpha: true,
    premultipliedAlpha: true,
    antialias: false,
    preserveDrawingBuffer: true,
    depth: false,
    stencil: false,
  });
  if (!gl) return null;
  const program = gl.createProgram();
  const texture = gl.createTexture();
  function dispose() {
    gl.deleteTexture(texture);
    gl.deleteProgram(program);
  }
  if (!program || !texture) {
    dispose();
    return null;
  }
  for (const [type, source] of [
    [gl.VERTEX_SHADER, vertex],
    [gl.FRAGMENT_SHADER, fragment],
  ]) {
    const shader = gl.createShader(type);
    if (!shader) {
      dispose();
      return null;
    }
    gl.shaderSource(shader, source);
    gl.compileShader(shader);
    gl.attachShader(program, shader);
    gl.deleteShader(shader);
  }
  gl.linkProgram(program);
  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
    dispose();
    return null;
  }
  gl.useProgram(program);
  const loc = (name) => gl.getUniformLocation(program, name);
  const uniforms = {
    size: loc("size"),
    lanes: loc("lanes[0]"),
    vertical: loc("vertical"),
    rev: loc("rev"),
    phase: loc("phase"),
    style: loc("style"),
    centroid: loc("centroidColor"),
    timeScale: loc("timeScale"),
  };
  gl.bindTexture(gl.TEXTURE_2D, texture);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
  const limit = gl.getParameter(gl.MAX_TEXTURE_SIZE);
  let data = new Float32Array(0),
    width = 0,
    height = 0;

  // Each band contains its backing extent, CSS extent and backing offset.
  // timeCss is the CSS extent of the entire time axis, including capped DPR.
  function draw(input, bands, { timeCss, envelopeWidth, traceWidth }) {
    const n = input.length;
    if (!n || n > 64 || bands.length !== 3 * n || gl.isContextLost()) return false;
    const first = input[0],
      geo = panelOrientation(first.orientation);
    const timePixels = geo.vertical ? canvas.height : canvas.width;
    const w = first.bucketCount;
    if (
      !w ||
      w > limit ||
      !timePixels ||
      !(timeCss > 0) ||
      canvas.width !== gl.drawingBufferWidth ||
      canvas.height !== gl.drawingBufferHeight
    )
      return false;
    for (let l = 0; l < n; l++) {
      const lane = input[l];
      if (
        lane.bucketCount !== w ||
        lane.orientation !== first.orientation ||
        lane.fracPhase !== first.fracPhase ||
        lane.frequencyColor !== first.frequencyColor ||
        lane.timePixels !== timePixels ||
        !(bands[l * 3] > 0 && bands[l * 3 + 1] > 0)
      )
        return false;
    }
    if (width !== w || height !== n) {
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA32F, w, n, 0, gl.RGBA, gl.FLOAT, null);
      if (gl.getError() !== gl.NO_ERROR) {
        width = 0;
        return false;
      }
      width = w;
      height = n;
      data = new Float32Array(n * w * 4);
    }
    for (let l = 0; l < n; l++) writeWaveformColumns(data, l * w * 4, input[l]);
    gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, w, n, gl.RGBA, gl.FLOAT, data);
    gl.uniform2f(uniforms.size, canvas.width, canvas.height);
    gl.uniform3fv(uniforms.lanes, bands);
    gl.uniform1i(uniforms.vertical, +geo.vertical);
    gl.uniform1i(uniforms.rev, +geo.reversed);
    gl.uniform1f(uniforms.phase, first.fracPhase);
    gl.uniform1f(uniforms.timeScale, timeCss / timePixels);
    gl.uniform3f(
      uniforms.style,
      envelopeWidth,
      traceWidth,
      first.frequencyColor ? 1 : CHART_FILL_OPACITY
    );
    gl.uniform3fv(
      uniforms.centroid,
      parseCssRgb(first.themeColors.centroid).map((v) => v / 255)
    );
    gl.viewport(0, 0, canvas.width, canvas.height);
    gl.clear(gl.COLOR_BUFFER_BIT);
    gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, n);
    return true;
  }
  return { draw, dispose, glLost: () => gl.isContextLost() };
}
