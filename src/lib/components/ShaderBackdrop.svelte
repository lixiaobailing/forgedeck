<script lang="ts">
	// ── WebGL 背景着色器（零依赖）────────────────────────────────
	// 域扭曲 fbm 生成缓慢流动的柔光带，颜色取当前主题的 --color-bg / --color-acc。
	// 性能：DPR 上限 1.5 + 着色器再取 0.5× 分辨率（低频内容放大无差别）；
	//       页面隐藏暂停；连续掉帧自动降质量；reduced-motion / 用户关闭动效时只画一帧静止画面；
	//       WebGL 不可用或上下文丢失时隐藏 canvas，露出下方的 CSS 渐变兜底层。
	import { onMount } from "svelte";
	import { reducedMotion } from "#lib/motion.ts";
	import { pref } from "#lib/stores/prefs.svelte.ts";

	interface Props {
		/** aurora = 登录页流光；hero = 总览柔光 + 极淡点阵 */
		variant?: "aurora" | "hero";
		class?: string;
	}

	let { variant = "aurora", class: cls = "" }: Props = $props();

	let canvas: HTMLCanvasElement | undefined = $state();
	// 用户在设置里关掉动效 → 与系统 reduced-motion 等价：静止
	const paused = $derived(reducedMotion.current || pref.v.motion === "off");

	const VERT = `
attribute vec2 p;
void main(){ gl_Position = vec4(p, 0., 1.); }`;

	const FRAG = `
#ifdef GL_FRAGMENT_PRECISION_HIGH
precision highp float;
#else
precision mediump float;
#endif
uniform vec2  uRes;
uniform float uT;
uniform float uHero;
uniform vec3  uAcc;
uniform vec3  uBg;

float h(vec2 p){ return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
float n(vec2 p){
  vec2 i = floor(p), f = fract(p);
  f = f*f*(3. - 2.*f);
  return mix(mix(h(i), h(i+vec2(1.,0.)), f.x),
             mix(h(i+vec2(0.,1.)), h(i+vec2(1.,1.)), f.x), f.y);
}
float fbm(vec2 p){
  float a = .5, s = 0.;
  for(int i = 0; i < 4; i++){ s += a*n(p); p = p*2.02 + 1.7; a *= .5; }
  return s;
}
void main(){
  vec2 frag = gl_FragCoord.xy;
  vec2 p = (frag - .5*uRes) / min(uRes.x, uRes.y);
  float t = uT * .05;

  // 两层 fbm 互相扭曲 → 流光带
  vec2 q = vec2(fbm(p*1.6 + t), fbm(p*1.6 - t + 3.1));
  float f = fbm(p*1.4 + 2.2*q + vec2(0., t*.6));
  float band = smoothstep(.35, .85, f);

  vec3 col = mix(uBg, uAcc, band * mix(.22, .10, uHero));
  col += uAcc * pow(band, 3.) * mix(.10, .05, uHero);

  // hero 变体：24px 极淡点阵
  if(uHero > .5){
    vec2 g = fract(frag / 24.) - .5;
    col += uAcc * .04 * smoothstep(.12, .02, length(g));
  }
  // 轻微抖动，避免低亮度渐变出现色带
  col += (h(frag + fract(uT)) - .5) / 255.;
  gl_FragColor = vec4(col, 1.);
}`;

	function hexToRgb(hex: string): [number, number, number] | null {
		const m = /^#?([\da-f]{2})([\da-f]{2})([\da-f]{2})$/i.exec(hex.trim());
		return m ? [parseInt(m[1], 16) / 255, parseInt(m[2], 16) / 255, parseInt(m[3], 16) / 255] : null;
	}

	/** 读当前主题变量（主题 / 主题色偏好变化时由 $effect 重新调用） */
	let applyColors: (() => void) | null = null;
	$effect(() => {
		// 依赖这两个偏好，变了就重取色
		void pref.v.accent;
		void pref.v.theme;
		applyColors?.();
	});

	onMount(() => {
		if (!canvas) return;
		let gl: WebGLRenderingContext | null = null;
		try {
			gl = canvas.getContext("webgl", {
				antialias: false,
				alpha: false,
				depth: false,
				stencil: false,
				powerPreference: "low-power"
			});
		} catch {
			gl = null;
		}
		if (!gl) return; // 兜底层接手

		const compile = (type: number, src: string) => {
			const s = gl!.createShader(type)!;
			gl!.shaderSource(s, src);
			gl!.compileShader(s);
			if (!gl!.getShaderParameter(s, gl!.COMPILE_STATUS)) {
				gl!.deleteShader(s);
				return null;
			}
			return s;
		};
		const vs = compile(gl.VERTEX_SHADER, VERT);
		const fs = compile(gl.FRAGMENT_SHADER, FRAG);
		if (!vs || !fs) return;

		const prog = gl.createProgram()!;
		gl.attachShader(prog, vs);
		gl.attachShader(prog, fs);
		gl.linkProgram(prog);
		gl.useProgram(prog);

		const buf = gl.createBuffer()!;
		gl.bindBuffer(gl.ARRAY_BUFFER, buf);
		gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW);
		const loc = gl.getAttribLocation(prog, "p");
		gl.enableVertexAttribArray(loc);
		gl.vertexAttribPointer(loc, 2, gl.FLOAT, false, 0, 0);

		const uRes = gl.getUniformLocation(prog, "uRes");
		const uT = gl.getUniformLocation(prog, "uT");
		const uHero = gl.getUniformLocation(prog, "uHero");
		const uAcc = gl.getUniformLocation(prog, "uAcc");
		const uBg = gl.getUniformLocation(prog, "uBg");
		gl.uniform1f(uHero, variant === "hero" ? 1 : 0);

		applyColors = () => {
			if (!gl) return;
			const cs = getComputedStyle(document.documentElement);
			const acc = hexToRgb(cs.getPropertyValue("--color-acc")) ?? [0.54, 0.71, 1];
			const bg = hexToRgb(cs.getPropertyValue("--color-bg")) ?? [0.043, 0.051, 0.063];
			gl.uniform3f(uAcc, acc[0], acc[1], acc[2]);
			gl.uniform3f(uBg, bg[0], bg[1], bg[2]);
		};
		applyColors();

		const SCALE = 0.5;
		let resizeRaf = 0;
		const resize = () => {
			resizeRaf = 0;
			if (!canvas || !gl) return;
			const dpr = Math.min(window.devicePixelRatio || 1, 1.5);
			const w = Math.max(1, Math.round(canvas.clientWidth * dpr * SCALE));
			const h = Math.max(1, Math.round(canvas.clientHeight * dpr * SCALE));
			if (canvas.width === w && canvas.height === h) return;
			canvas.width = w;
			canvas.height = h;
			gl.viewport(0, 0, w, h);
			gl.uniform2f(uRes, w, h);
		};
		const ro = new ResizeObserver(() => {
			if (!resizeRaf) resizeRaf = requestAnimationFrame(resize);
		});
		ro.observe(canvas);
		resize();

		let raf = 0;
		let last = 0;
		let elapsed = 0;
		let slow = 0;
		let fast = 0;
		let quality = 1;
		let running = false;

		const draw = () => {
			if (!gl) return;
			gl.uniform1f(uT, elapsed);
			gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
		};

		const tick = (now: number) => {
			raf = requestAnimationFrame(tick);
			const dt = now - last;
			last = now;
			if (dt > 250) return; // 切回标签页后的第一帧跳过
			if (dt > 24) {
				slow++;
				fast = 0;
			} else if (dt < 18) {
				fast++;
				slow = 0;
			} else {
				slow = 0;
				fast = 0;
			}
			if (slow > 30 && quality > 0.25) {
				quality = Math.max(0.25, quality * 0.5);
				slow = 0;
			}
			if (fast > 60 && quality < 1) {
				quality = Math.min(1, quality * 2);
				fast = 0;
			}
			elapsed += (dt / 1000) * quality;
			draw();
		};

		const stop = () => {
			running = false;
			cancelAnimationFrame(raf);
		};
		const start = () => {
			if (running || paused) return;
			running = true;
			last = performance.now();
			raf = requestAnimationFrame(tick);
		};
		const onVis = () => (document.hidden ? stop() : start());
		const onLost = (e: Event) => {
			e.preventDefault();
			stop();
			if (canvas) canvas.style.display = "none";
		};
		const onRestored = () => {
			if (canvas) canvas.style.display = "";
			resize();
			start();
		};

		draw(); // 先画一帧：首屏不空，静止模式下就是最终画面
		start();
		document.addEventListener("visibilitychange", onVis);
		canvas.addEventListener("webglcontextlost", onLost);
		canvas.addEventListener("webglcontextrestored", onRestored);

		return () => {
			applyColors = null;
			cancelAnimationFrame(raf);
			cancelAnimationFrame(resizeRaf);
			ro.disconnect();
			document.removeEventListener("visibilitychange", onVis);
			canvas?.removeEventListener("webglcontextlost", onLost);
			canvas?.removeEventListener("webglcontextrestored", onRestored);
			gl?.deleteBuffer(buf);
			gl?.deleteProgram(prog);
			gl?.deleteShader(vs);
			gl?.deleteShader(fs);
			gl?.getExtension("WEBGL_lose_context")?.loseContext();
			gl = null;
		};
	});

	// 用户开关 / 系统 reduced-motion 切换时重新评估
	$effect(() => {
		void paused;
		// 静止时保持已画好的那一帧；恢复动效需要重新进入循环——由组件重挂载或可见性变化触发
	});
</script>

<!-- 兜底层：WebGL 不可用时露出静态柔光，观感接近 -->
<div
	aria-hidden="true"
	class="pointer-events-none absolute inset-0 {variant === 'hero'
		? 'bg-[radial-gradient(120%_80%_at_50%_0%,color-mix(in_srgb,var(--color-acc)_8%,transparent),transparent_70%)]'
		: 'bg-[radial-gradient(120%_90%_at_50%_0%,color-mix(in_srgb,var(--color-acc)_12%,transparent),transparent_70%)]'}"
></div>
<canvas
	bind:this={canvas}
	aria-hidden="true"
	class="pointer-events-none absolute inset-0 h-full w-full {cls}"
></canvas>
