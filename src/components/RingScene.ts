import * as THREE from 'three';
import { EffectComposer } from 'three/addons/postprocessing/EffectComposer.js';
import { OutputPass } from 'three/addons/postprocessing/OutputPass.js';
import { RenderPass } from 'three/addons/postprocessing/RenderPass.js';
import { UnrealBloomPass } from 'three/addons/postprocessing/UnrealBloomPass.js';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';
import gsap from 'gsap';

// Colores
const BACKGROUND = '#0c1218';
const LIGHT_COLOR = 0xffffff;
const FRAME_COLOR = 0x2a3038;
const HUB_COLOR = 0x5a626c;

// Anillo (medidas relativas al radio exterior)
const SEGMENT_COUNT = 15;
const RING_SCREEN_HEIGHT = 0.13; // diámetro del anillo / alto del viewport
// Por debajo de esta relación ancho/alto (pantallas verticales) el anillo se achica
// en proporción al ancho, para no quedar enorme frente al logo.
const RING_PORTRAIT_ASPECT = 0.8;
const RING_BAND = 0.36; // ancho radial de la banda luminosa
const RING_DEPTH = 0.5; // grosor a lo largo del eje
const SEGMENT_GAP = 0.16; // fracción del arco ocupada por el marco entre segmentos
const EMISSIVE_INTENSITY = 2.2;

// Postprocesado
const BLOOM_STRENGTH = 0.65;
const BLOOM_RADIUS = 0.4;
const BLOOM_THRESHOLD = 0.85;
// Peso de cada mip del bloom, del más nítido al más ancho. Bajar los últimos
// acorta el halo; con los valores por defecto (todo 1) el brillo invade la pantalla.
const BLOOM_MIP_WEIGHTS = [0.3, 0.45, 0.28, 0.1, 0.03];
const TONE_EXPOSURE = 0.9;

// Cámara fija
const CAMERA_FOV = 35;
const CAMERA_DISTANCE = 10;
const CAMERA_HEIGHT = 0.6;
const CAMERA_TARGET_Y = 0.35;

// Piso
const FLOOR_GLOW_OPACITY = 0.12;
const ENVIRONMENT_INTENSITY = 0.22; // brillo de los metales

// Timeline (segundos, suman 8)
const T_ROLL = 2.0;
const T_TURN = 1.8;
const T_TO_O = 1.2;
const T_CROSSFADE = 0.8;
const T_IGNITE = 1.7;
const T_HOLD = 0.5;
const ROLL_YAW = 0.55; // ángulo de tres cuartos mientras rueda
const TURN_ANGLE = 1.45; // casi de canto (π/2 lo dejaría con grosor cero)
const FINAL_GLOW = 0.75;

// Posición de la "O" dentro de rotec-blanco-sin-fondo.svg (viewBox 4 206 792 392),
// como fracción del ancho/alto del logo. Si cambia el SVG, hay que recalcularlas.
const LOGO_O_CENTER_X = 0.3621;
const LOGO_O_CENTER_Y = 0.4102;
const LOGO_O_DIAMETER = 0.1559; // fracción del ancho del logo

const MAX_PIXEL_RATIO = 2;

export type LogoLayers = {
	mark: HTMLElement;
	metal: HTMLElement;
	lit: HTMLElement;
};

export type RingSceneHandle = {
	destroy: () => void;
};

type Disposable = { dispose: () => void };

export function mountRingScene(
	canvas: HTMLCanvasElement,
	layers: LogoLayers,
	onFallback: () => void,
	onComplete: () => void,
): RingSceneHandle {
	if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
		onFallback();
		return { destroy() {} };
	}

	let renderer: THREE.WebGLRenderer;
	try {
		renderer = new THREE.WebGLRenderer({ canvas, antialias: true, powerPreference: 'high-performance' });
	} catch {
		onFallback();
		return { destroy() {} };
	}

	const disposables: Disposable[] = [];
	const track = <T extends Disposable>(item: T) => {
		disposables.push(item);
		return item;
	};

	// OutputPass aplica ACES a todo, incluido el fondo: se precompensa para que
	// el color final en pantalla sea BACKGROUND y el piso se funda sin horizonte.
	const background = inverseAces(new THREE.Color(BACKGROUND), TONE_EXPOSURE);
	renderer.setClearColor(background, 1);
	renderer.outputColorSpace = THREE.SRGBColorSpace;
	renderer.toneMapping = THREE.ACESFilmicToneMapping;
	renderer.toneMappingExposure = TONE_EXPOSURE;

	const scene = new THREE.Scene();
	scene.fog = new THREE.Fog(background, CAMERA_DISTANCE + 4, CAMERA_DISTANCE + 22);

	// El clear color no pasa por el mismo camino de color que los materiales;
	// una cúpula con material sin luz garantiza que fondo, niebla y piso coincidan.
	const backdrop = new THREE.Mesh(
		track(new THREE.SphereGeometry(70, 32, 16)),
		track(new THREE.MeshBasicMaterial({ color: background, side: THREE.BackSide, fog: false, depthWrite: false })),
	);
	backdrop.renderOrder = -1;
	scene.add(backdrop);

	const pmrem = new THREE.PMREMGenerator(renderer);
	const room = new RoomEnvironment();
	const envTarget = track(pmrem.fromScene(room, 0.04));
	room.dispose();
	pmrem.dispose();
	scene.environment = envTarget.texture;
	scene.environmentIntensity = ENVIRONMENT_INTENSITY;

	const keyLight = new THREE.DirectionalLight(0xdfe6ff, 0.6);
	keyLight.position.set(-3, 4, 5);
	scene.add(keyLight);

	const camera = new THREE.PerspectiveCamera(CAMERA_FOV, 1, 0.1, 80);
	camera.position.set(0, CAMERA_HEIGHT, CAMERA_DISTANCE);
	camera.lookAt(0, CAMERA_TARGET_Y, 0);

	const halfHeight = CAMERA_DISTANCE * Math.tan(THREE.MathUtils.degToRad(CAMERA_FOV / 2));
	const radius = RING_SCREEN_HEIGHT * halfHeight;

	const ring = buildRing(radius, track);
	scene.add(ring.group);

	const floorY = -radius;
	const floor = buildFloorGlow(floorY, track);
	scene.add(floor.glow);

	const composer = track(new EffectComposer(renderer));
	composer.addPass(new RenderPass(scene, camera));
	const bloomPass = track(new UnrealBloomPass(new THREE.Vector2(1, 1), BLOOM_STRENGTH, BLOOM_RADIUS, BLOOM_THRESHOLD));
	bloomPass.bloomTintColors.forEach((tint, i) => tint.setScalar(BLOOM_MIP_WEIGHTS[i] ?? 0));
	composer.addPass(bloomPass);
	composer.addPass(track(new OutputPass()));

	const oTarget = { position: new THREE.Vector3(), scale: 1 };
	const ndc = new THREE.Vector3();
	const direction = new THREE.Vector3();
	const left = new THREE.Vector3();
	const right = new THREE.Vector3();

	const screenToRingPlane = (x: number, y: number, rect: DOMRect, out: THREE.Vector3) => {
		ndc.set(((x - rect.left) / rect.width) * 2 - 1, -((y - rect.top) / rect.height) * 2 + 1, 0.5).unproject(camera);
		direction.copy(ndc).sub(camera.position).normalize();
		return out.copy(camera.position).addScaledVector(direction, -camera.position.z / direction.z);
	};

	const measureO = () => {
		const canvasRect = canvas.getBoundingClientRect();
		const markRect = layers.mark.getBoundingClientRect();
		if (!canvasRect.width || !markRect.width) return;

		const cx = markRect.left + markRect.width * LOGO_O_CENTER_X;
		const cy = markRect.top + markRect.height * LOGO_O_CENTER_Y;
		const half = (markRect.width * LOGO_O_DIAMETER) / 2;

		screenToRingPlane(cx, cy, canvasRect, oTarget.position);
		screenToRingPlane(cx - half, cy, canvasRect, left);
		screenToRingPlane(cx + half, cy, canvasRect, right);
		oTarget.scale = left.distanceTo(right) / (2 * radius);
	};

	const state = { roll: 0, turn: 0, toO: 0, fade: 0 };
	let running = true;
	let frame = 0;

	const updateScene = () => {
		const fit = Math.min(1, camera.aspect / RING_PORTRAIT_ASPECT);
		const rollRadius = radius * fit;
		const startX = -(halfHeight * camera.aspect + rollRadius * 2.2);
		const rollX = THREE.MathUtils.lerp(startX, 0, state.roll);
		const restY = floorY + rollRadius;

		ring.group.position.set(
			THREE.MathUtils.lerp(rollX, oTarget.position.x, state.toO),
			THREE.MathUtils.lerp(restY, oTarget.position.y, state.toO),
			0,
		);
		// Rodar sin deslizar: ángulo = distancia recorrida / radio.
		ring.group.rotation.set(
			0,
			ROLL_YAW * (1 - state.roll) + Math.sin(state.turn * Math.PI) * TURN_ANGLE,
			-(rollX - startX) / rollRadius,
		);
		ring.group.scale.setScalar(THREE.MathUtils.lerp(fit, oTarget.scale, state.toO));
		floor.glow.scale.set(rollRadius * 5, rollRadius * 1.4, 1);

		const visibility = 1 - state.fade;
		ring.light.emissiveIntensity = EMISSIVE_INTENSITY * visibility * visibility;
		for (const material of ring.materials) material.opacity = visibility;
		ring.group.visible = visibility > 0;

		floor.glow.position.x = rollX;
		floor.glowMaterial.opacity = FLOOR_GLOW_OPACITY * (1 - state.toO) * visibility;
	};

	const render = () => {
		updateScene();
		composer.render();
	};

	const loop = () => {
		if (!running) return;
		frame = requestAnimationFrame(loop);
		render();
	};

	const applySize = () => {
		const rect = canvas.parentElement?.getBoundingClientRect() ?? canvas.getBoundingClientRect();
		const width = Math.max(1, Math.round(rect.width));
		const height = Math.max(1, Math.round(rect.height));
		const ratio = Math.min(window.devicePixelRatio || 1, MAX_PIXEL_RATIO);

		renderer.setPixelRatio(ratio);
		renderer.setSize(width, height, false);
		composer.setPixelRatio(ratio);
		composer.setSize(width, height);

		camera.aspect = width / height;
		camera.updateProjectionMatrix();
		camera.updateMatrixWorld();
		measureO();
		if (!running) render();
	};

	applySize();
	const resizeObserver = new ResizeObserver(applySize);
	resizeObserver.observe(canvas.parentElement ?? canvas);

	const timeline = gsap.timeline({
		onComplete: () => {
			running = false;
			cancelAnimationFrame(frame);
			render();
			onComplete();
		},
	});

	let at = 0;
	timeline.to(state, { roll: 1, duration: T_ROLL, ease: 'power2.out' }, at);
	at += T_ROLL;
	timeline.to(state, { turn: 1, duration: T_TURN, ease: 'power2.inOut' }, at);
	at += T_TURN;
	timeline.to(state, { toO: 1, duration: T_TO_O, ease: 'power2.inOut' }, at);
	at += T_TO_O;
	timeline.to(state, { fade: 1, duration: T_CROSSFADE, ease: 'power1.inOut' }, at);
	timeline.to(layers.metal, { opacity: 1, duration: T_CROSSFADE, ease: 'power1.inOut' }, at);
	at += T_CROSSFADE;

	const ignite = gsap.timeline();
	ignite
		.to(layers.lit, { opacity: 0.85, duration: 0.07, ease: 'none' })
		.to(layers.lit, { opacity: 0.08, duration: 0.06, ease: 'none' })
		.to(layers.lit, { opacity: 0.7, duration: 0.05, ease: 'none' }, '+=0.1')
		.to(layers.lit, { opacity: 0.15, duration: 0.07, ease: 'none' }, '+=0.08')
		.to(layers.lit, { opacity: 0.95, duration: 0.05, ease: 'none' }, '+=0.12')
		.to(layers.lit, { opacity: 1, duration: 0.35, ease: 'power2.out' })
		.to(layers.mark, { '--glow': 1, duration: T_IGNITE * 0.75, ease: 'power2.out' }, 0.2);
	timeline.add(ignite, at);
	at += T_IGNITE;
	timeline.to(layers.mark, { '--glow': FINAL_GLOW, duration: T_HOLD, ease: 'sine.out' }, at);

	loop();

	let destroyed = false;
	const destroy = () => {
		if (destroyed) return;
		destroyed = true;
		running = false;
		cancelAnimationFrame(frame);
		resizeObserver.disconnect();
		timeline.kill();
		keyLight.dispose();
		for (const item of disposables) item.dispose();
		renderer.dispose();
		renderer.forceContextLoss();
	};

	return { destroy };
}

function buildRing(radius: number, track: <T extends Disposable>(item: T) => T) {
	const group = new THREE.Group();
	const band = radius * RING_BAND;
	const depth = radius * RING_DEPTH;
	const frame = band * 0.09;
	const outerLit = radius - frame;
	const innerLit = radius - band + frame;
	const middle = (outerLit + innerLit) / 2;
	const step = (Math.PI * 2) / SEGMENT_COUNT;
	const chord = 2 * middle * Math.sin(step / 2);

	const light = track(
		new THREE.MeshStandardMaterial({
			color: LIGHT_COLOR,
			emissive: LIGHT_COLOR,
			emissiveIntensity: EMISSIVE_INTENSITY,
			roughness: 0.35,
			metalness: 0,
			transparent: true,
		}),
	);
	const frameMaterial = track(
		new THREE.MeshStandardMaterial({ color: FRAME_COLOR, metalness: 1, roughness: 0.3, transparent: true }),
	);
	const hubMaterial = track(
		new THREE.MeshStandardMaterial({
			color: HUB_COLOR,
			metalness: 1,
			roughness: 0.25,
			side: THREE.DoubleSide,
			transparent: true,
		}),
	);

	// Caras de BoxGeometry: +x, -x, +y (borde exterior), -y (borde interior), +z, -z.
	// Solo el frente, la espalda y el borde exterior emiten luz.
	const segmentGeometry = track(new THREE.BoxGeometry(chord * (1 - SEGMENT_GAP), outerLit - innerLit, depth * 0.92));
	const segmentMaterials = [frameMaterial, frameMaterial, light, frameMaterial, light, light];
	const dividerGeometry = track(new THREE.BoxGeometry(chord * SEGMENT_GAP * 0.9, band, depth));

	for (let i = 0; i < SEGMENT_COUNT; i += 1) {
		const angle = i * step;
		const segment = new THREE.Mesh(segmentGeometry, segmentMaterials);
		segment.position.set(Math.cos(angle) * middle, Math.sin(angle) * middle, 0);
		segment.rotation.z = angle - Math.PI / 2;
		group.add(segment);

		const dividerAngle = angle + step / 2;
		const dividerRadius = radius - band / 2;
		const divider = new THREE.Mesh(dividerGeometry, frameMaterial);
		divider.position.set(Math.cos(dividerAngle) * dividerRadius, Math.sin(dividerAngle) * dividerRadius, 0);
		divider.rotation.z = dividerAngle - Math.PI / 2;
		group.add(divider);
	}

	const outerRimGeometry = track(new THREE.TorusGeometry(radius - frame / 2, frame / 2, 8, 128));
	const innerRimGeometry = track(new THREE.TorusGeometry(radius - band + frame / 2, frame / 2, 8, 128));
	for (const z of [depth / 2, -depth / 2]) {
		const outerRim = new THREE.Mesh(outerRimGeometry, frameMaterial);
		outerRim.position.z = z;
		const innerRim = new THREE.Mesh(innerRimGeometry, frameMaterial);
		innerRim.position.z = z;
		group.add(outerRim, innerRim);
	}

	const hubRadius = radius - band;
	const hubGeometry = track(new THREE.CylinderGeometry(hubRadius, hubRadius, depth * 0.8, 64, 1, true));
	const hub = new THREE.Mesh(hubGeometry, hubMaterial);
	hub.rotation.x = Math.PI / 2;
	group.add(hub);

	const axleGeometry = track(new THREE.TorusGeometry(hubRadius * 0.9, band * 0.08, 12, 96));
	group.add(new THREE.Mesh(axleGeometry, hubMaterial));

	group.traverse((object) => {
		object.renderOrder = 3;
	});

	return { group, light, materials: [light, frameMaterial, hubMaterial] };
}

function buildFloorGlow(floorY: number, track: <T extends Disposable>(item: T) => T) {
	const glowMap = track(
		radialTexture([
			[0, 1],
			[0.35, 0.35],
			[0.5, 0],
		]),
	);
	// Sprite y no decal en el piso: con la cámara tan baja, un plano horizontal
	// se aplasta hasta verse como una línea de horizonte.
	const glowMaterial = track(
		new THREE.SpriteMaterial({
			color: LIGHT_COLOR,
			map: glowMap,
			transparent: true,
			opacity: 0,
			blending: THREE.AdditiveBlending,
			depthWrite: false,
			depthTest: false,
		}),
	);
	const glow = new THREE.Sprite(glowMaterial);
	glow.position.set(0, floorY, 0.05);
	glow.renderOrder = 2;

	return { glow, glowMaterial };
}

function radialTexture(stops: Array<[offset: number, alpha: number]>) {
	const size = 256;
	const canvas = document.createElement('canvas');
	canvas.width = size;
	canvas.height = size;
	const context = canvas.getContext('2d');
	if (context) {
		const gradient = context.createRadialGradient(size / 2, size / 2, 0, size / 2, size / 2, size / 2);
		for (const [offset, alpha] of stops) gradient.addColorStop(offset, `rgba(255, 255, 255, ${alpha})`);
		context.fillStyle = gradient;
		context.fillRect(0, 0, size, size);
	}
	const texture = new THREE.CanvasTexture(canvas);
	texture.colorSpace = THREE.SRGBColorSpace;
	return texture;
}

// Réplica en CPU del ACESFilmicToneMapping de three.js, para invertirlo.
function aces(rgb: [number, number, number], exposure: number): [number, number, number] {
	const k = exposure / 0.6;
	const [r, g, b] = [rgb[0] * k, rgb[1] * k, rgb[2] * k];
	const fit = (v: number) => (v * (v + 0.0245786) - 0.000090537) / (v * (0.983729 * v + 0.432951) + 0.238081);
	const x = fit(0.59719 * r + 0.35458 * g + 0.04823 * b);
	const y = fit(0.076 * r + 0.90834 * g + 0.01566 * b);
	const z = fit(0.0284 * r + 0.13383 * g + 0.83777 * b);
	const clamp = (v: number) => THREE.MathUtils.clamp(v, 0, 1);
	return [
		clamp(1.60475 * x - 0.53108 * y - 0.07367 * z),
		clamp(-0.10208 * x + 1.10813 * y - 0.00605 * z),
		clamp(-0.00327 * x - 0.07276 * y + 1.07602 * z),
	];
}

function inverseAces(target: THREE.Color, exposure: number) {
	const goal: [number, number, number] = [target.r, target.g, target.b];
	const guess: [number, number, number] = [...goal];
	for (let pass = 0; pass < 12; pass += 1) {
		for (let channel = 0; channel < 3; channel += 1) {
			let low = 0;
			let high = 1;
			for (let i = 0; i < 24; i += 1) {
				guess[channel] = (low + high) / 2;
				if (aces(guess, exposure)[channel] < goal[channel]) low = guess[channel];
				else high = guess[channel];
			}
		}
	}
	return new THREE.Color(guess[0], guess[1], guess[2]);
}
