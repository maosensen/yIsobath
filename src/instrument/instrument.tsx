import { useQuery } from "@tanstack/react-query";
import {
	useCallback,
	useEffect,
	useMemo,
	useRef,
	useState,
	useSyncExternalStore,
} from "react";
import { toast } from "sonner";
import {
	AlertDialog,
	AlertDialogAction,
	AlertDialogCancel,
	AlertDialogContent,
	AlertDialogDescription,
	AlertDialogFooter,
	AlertDialogHeader,
	AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import {
	ContextMenu,
	ContextMenuContent,
	ContextMenuGroup,
	ContextMenuItem,
	ContextMenuLabel,
	ContextMenuSeparator,
	ContextMenuShortcut,
	ContextMenuTrigger,
} from "@/components/ui/context-menu";
import {
	DropdownMenu,
	DropdownMenuContent,
	DropdownMenuGroup,
	DropdownMenuItem,
	DropdownMenuLabel,
	DropdownMenuRadioGroup,
	DropdownMenuRadioItem,
	DropdownMenuSeparator,
	DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { useReducedMotionSafe } from "@/hooks/use-reduced-motion";
import { useWindowDrag } from "@/hooks/use-window-drag";
import { pickDirectory } from "@/lib/dialogs";
import { logger } from "@/lib/logger";
import { useLocale, useLocaleStore } from "@/lib/stores/locale-store";
import {
	devOptions,
	errorText,
	expandFolder,
	isCancel,
	moveToTrash,
	openPrivacySettings,
	type Progress,
	revealInFinder,
	runSurvey,
	type SurveyResult,
	type SurveyTarget,
	stopSurvey,
	surveyPlaces,
} from "@/lib/survey";
import { LANGUAGE_NAMES, localeCodes, T } from "@/lib/text";
import {
	ISO_RULES,
	ISO_TYPE_KEYS,
	ISO_TYPES,
	riskCopy,
	ruleCopy,
	typeLabel,
} from "./catalog";
import { buildIsobathVolume, ISO_VOLUME } from "./demo";
import { Engine, type Lens, type ViewMode } from "./engine";
import * as fmt from "./format";
import { AGE_RAMP, TYPE_COLOR } from "./palette";
import {
	AgeStrata,
	Crumbs,
	FindingsPanel,
	FocusPanel,
	type ItemActions,
	roleText,
	SearchBox,
	SurveyPanel,
} from "./panels";
import { replaySeconds, surveyStamp, volumeOf } from "./survey";
import { demoVolume } from "./volume";

function demo() {
	const tree = buildIsobathVolume();
	return demoVolume(tree.root, {
		name: ISO_VOLUME.name,
		capacity: ISO_VOLUME.capacity,
		fs: ISO_VOLUME.fs,
		role: ISO_VOLUME.role,
		device: ISO_VOLUME.device,
		home: ["Users", "ada"],
		when: ISO_VOLUME.surveyedAt,
		free:
			ISO_VOLUME.capacity - ISO_VOLUME.disk.volumeUsed - ISO_VOLUME.disk.others,
		disk: ISO_VOLUME.disk,
	});
}

/** 数据卷的路径经过 firmlink 读起来是 /Users/…;复制出去的路径用这一种。 */
const DATA_VOLUME = "/System/Volumes/Data";
function shown(path: string) {
	return path.startsWith(`${DATA_VOLUME}/`)
		? path.slice(DATA_VOLUME.length)
		: path;
}

type Scan = {
	label: string;
	progress: Progress;
	started: number;
} | null;

type Pending = { target: SurveyTarget; label: string };

type Last = Pending & { stats: SurveyResult["stats"] };

const ZERO: Progress = { files: 0, dirs: 0, bytes: 0, current: "" };

const noop = () => () => {};

function basename(path: string) {
	const parts = path.split(/[\\/]/).filter(Boolean);
	return parts[parts.length - 1] ?? path;
}

// 选项的文字在渲染时读,切换语言之后跟着变
const LENSES: Lens[] = ["survey", "type", "age", "reclaim"];
const VIEWS: ViewMode[] = ["orbit", "plan"];

function Segmented<K extends string>({
	name,
	label,
	options,
	value,
	onChange,
	disabled,
}: {
	/** 不随语言变的名字,拿来拼 id。 */
	name: string;
	label: string;
	options: { key: K; label: string }[];
	value: K;
	onChange: (v: K) => void;
	disabled?: boolean;
}) {
	const id = `iso-seg-${name}`;
	// 不用 fieldset + legend:WebKit 不让浮动的 legend 排进同一行(桌面版跑在 WKWebView 里)
	return (
		<div
			className="iso-seg"
			role="radiogroup"
			aria-labelledby={id}
			data-disabled={disabled ? "true" : "false"}
		>
			<span className="iso-seg-label" id={id}>
				{label}
			</span>
			{options.map((o) => (
				<label key={o.key} data-checked={value === o.key ? "true" : "false"}>
					<input
						type="radio"
						name={id}
						value={o.key}
						checked={value === o.key}
						disabled={disabled}
						onChange={() => onChange(o.key)}
					/>
					<span>{o.label}</span>
				</label>
			))}
		</div>
	);
}

function Legend({ lens }: { lens: Lens }) {
	if (lens === "type")
		return (
			<ul className="iso-legend">
				{ISO_TYPE_KEYS.map((k) => (
					<li key={k} title={typeLabel(k)}>
						<i style={{ background: TYPE_COLOR[k] }} />
						{ISO_TYPES[k].code}
					</li>
				))}
			</ul>
		);
	if (lens === "age")
		return (
			<div className="iso-legend iso-legend-ramp">
				<span>{T.iso.legend.today}</span>
				<i
					style={{
						background: `linear-gradient(90deg, ${AGE_RAMP.join(", ")})`,
					}}
				/>
				<span>{T.iso.legend.sixYears}</span>
				<em>{T.iso.legend.ageNote}</em>
			</div>
		);
	if (lens === "reclaim")
		return (
			<div className="iso-legend iso-legend-ramp">
				<span>{T.iso.legend.none}</span>
				<i className="iso-legend-amber" />
				<span>{T.iso.legend.all}</span>
				<em>{T.iso.legend.reclaimNote}</em>
			</div>
		);
	return (
		<ul className="iso-legend iso-legend-kinds">
			<li>
				<i data-kind="dir" />
				{T.iso.legend.folder}
			</li>
			<li>
				<i data-kind="file" />
				{T.iso.legend.file}
			</li>
			<li>
				<i data-kind="loose" />
				{T.iso.legend.loose}
			</li>
			<li>
				<i data-kind="lines" />
				{T.iso.legend.lines}
			</li>
		</ul>
	);
}

function Mark() {
	return (
		<svg className="iso-mark" viewBox="0 0 28 28" aria-hidden="true">
			<circle cx="14" cy="14" r="3" />
			<path d="M14 6.5a7.5 7.5 0 0 1 7.5 7.5" />
			<path d="M14 3a11 11 0 0 1 11 11" />
			<path d="M3 14A11 11 0 0 1 9.2 4.1" />
			<path d="M6.5 14A7.5 7.5 0 0 1 10.3 7.5" />
		</svg>
	);
}

/** 界面语言:顶栏右端一个小菜单,各语言的名字用它自己的文字写。 */
function LanguageMenu() {
	const locale = useLocale();
	const setLocale = useLocaleStore((s) => s.setLocale);
	return (
		<DropdownMenu>
			<DropdownMenuTrigger
				render={
					<button
						type="button"
						className="iso-btn iso-btn-quiet iso-lang"
						title={T.language.label}
						aria-label={`${T.language.label}: ${LANGUAGE_NAMES[locale]}`}
					/>
				}
			>
				{LANGUAGE_NAMES[locale]}
			</DropdownMenuTrigger>
			<DropdownMenuContent align="end" className="iso-menu">
				<DropdownMenuGroup>
					<DropdownMenuLabel>{T.language.label}</DropdownMenuLabel>
					<DropdownMenuRadioGroup
						value={locale}
						onValueChange={(code) =>
							setLocale(code as (typeof localeCodes)[number])
						}
					>
						{localeCodes.map((code) => (
							<DropdownMenuRadioItem key={code} value={code}>
								{LANGUAGE_NAMES[code]}
							</DropdownMenuRadioItem>
						))}
					</DropdownMenuRadioGroup>
				</DropdownMenuGroup>
			</DropdownMenuContent>
		</DropdownMenu>
	);
}

export function Instrument() {
	const stage = useRef<HTMLElement>(null);
	const viewport = useRef<HTMLDivElement>(null);
	const gl = useRef<HTMLCanvasElement>(null);
	const layer = useRef<HTMLCanvasElement>(null);
	const top = useRef<HTMLElement>(null);
	const tools = useRef<HTMLDivElement>(null);
	const left = useRef<HTMLElement>(null);
	const right = useRef<HTMLElement>(null);
	const bottom = useRef<HTMLElement>(null);
	const [engine, setEngine] = useState<Engine | null>(null);
	const reduced = useReducedMotionSafe();
	const drag = useWindowDrag();
	// 换语言时整个仪器重新渲染(面板读 T);画布上的字由引擎重画,不重挂、不丢掉眼前的测量
	const locale = useLocale();
	// biome-ignore lint/correctness/useExhaustiveDependencies: 语言一变就要重画画布上的字
	useEffect(() => {
		engine?.relabel();
	}, [engine, locale]);

	const measure = useCallback((e: Engine) => {
		const vp = viewport.current;
		if (!vp) return;
		const r = vp.getBoundingClientRect();
		e.resize(r.width, r.height, window.devicePixelRatio || 1);
		const wide = window.matchMedia("(min-width: 1080px)").matches;
		e.wheelZoom = wide;
		if (!wide) {
			e.setInsets({ left: 0, right: 0, top: 0, bottom: 0 });
			return;
		}
		const lr = left.current?.getBoundingClientRect();
		const rr = right.current?.getBoundingClientRect();
		const tr =
			tools.current?.getBoundingClientRect() ??
			top.current?.getBoundingClientRect();
		const br = bottom.current?.getBoundingClientRect();
		e.setInsets({
			left: lr ? lr.right - r.left + 12 : 0,
			right: rr ? r.right - rr.left + 12 : 0,
			top: tr ? tr.bottom - r.top + 6 : 0,
			bottom: br ? r.bottom - br.top + 6 : 0,
		});
	}, []);

	useEffect(() => {
		const vp = viewport.current;
		const c = gl.current;
		const l = layer.current;
		if (!vp || !c || !l) return;
		const e = new Engine(demo());
		e.attach(vp, c, l);
		if (e.gpu) logger.info(e.gpu, "webgl2");
		const ro = new ResizeObserver(() => measure(e));
		ro.observe(vp);
		if (stage.current) ro.observe(stage.current);
		measure(e);
		e.startReplay(ISO_VOLUME.replaySeconds);
		if (import.meta.env.DEV) (window as unknown as { __iso: Engine }).__iso = e;
		setEngine(e);
		return () => {
			ro.disconnect();
			e.detach();
		};
	}, [measure]);

	useEffect(() => {
		engine?.setReduced(reduced);
	}, [engine, reduced]);

	const state = useSyncExternalStore(
		engine?.subscribe ?? noop,
		() => engine?.getSnapshot() ?? null,
		() => null,
	);
	const v = engine?.volume ?? null;
	const done = state?.phase === "complete";
	const native = !!v && v.meta.source !== "demo";

	// ---------- 测量 ----------
	const places = useQuery({
		queryKey: ["survey-places"],
		queryFn: surveyPlaces,
	});
	const volumeLabel = places.data?.volumeName ?? "Macintosh HD";
	const [scan, setScan] = useState<Scan>(null);
	// 存错误本身、渲染时再成句,换语言之后跟着变
	const [scanError, setScanError] = useState<{ error: unknown } | null>(null);
	const [preflight, setPreflight] = useState<Pending | null>(null);
	const [acknowledged, setAcknowledged] = useState(false);
	const [last, setLast] = useState<Last | null>(null);

	const run = useCallback(
		async ({ target, label }: Pending) => {
			if (!engine) return;
			setScanError(null);
			setScan({ label, progress: ZERO, started: performance.now() });
			try {
				const result = await runSurvey(target, (progress) =>
					setScan((cur) => (cur ? { ...cur, progress } : cur)),
				);
				const vol = volumeOf(result, surveyStamp());
				engine.setVolume(
					vol,
					replaySeconds(vol),
					(result.stats.tookMs ?? 0) / 1000,
				);
				setLast({ target, label, stats: result.stats });
			} catch (err) {
				if (!isCancel(err)) setScanError({ error: err });
			} finally {
				setScan(null);
			}
		},
		[engine],
	);

	/** 整块盘与家目录:没有完全磁盘访问权限时先说清楚会发生什么。 */
	const begin = (p: Pending) => {
		if (scan) return;
		const guarded = p.target.kind !== "folder";
		if (
			guarded &&
			places.data &&
			!places.data.fullDiskAccess &&
			!acknowledged
		) {
			setPreflight(p);
			return;
		}
		void run(p);
	};

	// 离开这一页(或者开发时热重载)就别让上一次走盘在后台接着跑
	useEffect(
		() => () => {
			void stopSurvey(true);
		},
		[],
	);

	const pickFolder = async () => {
		const path = await pickDirectory(T.survey.pickTitle);
		if (path)
			begin({ target: { kind: "folder", path }, label: basename(path) });
	};

	const backToDemo = () => {
		engine?.setVolume(
			demo(),
			ISO_VOLUME.replaySeconds,
			ISO_VOLUME.replaySeconds,
		);
		setLast(null);
	};

	// 开发用:YISOBATH_SURVEY=volume|home|/abs/path 启动即测;YISOBATH_PERF=1 每 5 秒记一次帧时间
	useEffect(() => {
		if (!engine || !import.meta.env.DEV) return;
		let timer = 0;
		let cancelled = false;
		void devOptions().then((o) => {
			if (cancelled) return;
			if (o.survey) {
				const target: SurveyTarget =
					o.survey === "volume"
						? { kind: "volume" }
						: o.survey === "home"
							? { kind: "home" }
							: { kind: "folder", path: o.survey };
				void run({ target, label: basename(o.survey) });
			}
			if (o.perf)
				timer = window.setInterval(() => {
					const s = engine.getSnapshot();
					logger.info(
						{
							phase: s.phase,
							fps: Math.round(s.fps),
							frameMs: Number(s.frameMs.toFixed(1)),
							sectors: s.sectors,
							buffer: s.resolution,
							nodes: engine.volume.n,
						},
						"frame",
					);
				}, 5000);
		});
		return () => {
			cancelled = true;
			window.clearInterval(timer);
		};
	}, [engine, run]);

	// 面板的高度会随阶段变(日志 → 可回收),重新量一次取景
	const phase = state?.phase;
	useEffect(() => {
		if (engine && phase) measure(engine);
	}, [engine, phase, measure]);

	// ---------- 对一个地方的操作:访达、复制路径、移到废纸篓 ----------
	const [menuNode, setMenuNode] = useState(-1);
	const [trashing, setTrashing] = useState<{ i: number; busy: boolean } | null>(
		null,
	);

	const actions: ItemActions | undefined = useMemo(() => {
		if (!v || !native) return undefined;
		return {
			canTrash: (i) => i > 0 && v.isReal(i) && !!v.absPath(i),
			reveal: (i) => {
				const path = v.absPath(i);
				if (path)
					revealInFinder(path).catch((err) =>
						toast.error(T.item.reveal, { description: errorText(err) }),
					);
			},
			copyPath: (i) => {
				const path = v.absPath(i);
				if (!path) return;
				navigator.clipboard.writeText(shown(path)).then(
					() => toast(T.item.copied, { description: shown(path) }),
					() => {},
				);
			},
			trash: (i) => {
				if (i > 0 && v.isReal(i)) setTrashing({ i, busy: false });
			},
		};
	}, [v, native]);

	const confirmTrash = async () => {
		if (!engine || !v || !state || !trashing) return;
		const i = trashing.i;
		const path = v.absPath(i);
		if (!path) return;
		const name = v.name[i];
		setTrashing({ i, busy: true });
		const focus = v.segments(state.focus);
		const select = state.select >= 0 ? v.segments(state.select) : [];
		try {
			const result = await moveToTrash(path);
			engine.replaceVolume(volumeOf(result, v.meta.when), focus, select);
			setLast((cur) => (cur ? { ...cur, stats: result.stats } : cur));
			toast.success(T.trash.done(name), { description: T.trash.doneHint });
		} catch (err) {
			toast.error(T.trash.failed, { description: errorText(err) });
		}
		setTrashing(null);
	};

	// ---------- 折叠的目录:按需展开 ----------
	// 完整的树一直在 Rust 那边;点进一块折叠的目录,就请它把这一块按自己的尺度展开、
	// 整份测量重发一次,换卷之后再钻进去 —— 和移到废纸篓之后一样,视角不跳。
	useEffect(() => {
		if (!engine) return;
		let busy = false;
		engine.onExpand = (i) => {
			const v = engine.volume;
			const path = v.absPath(i);
			if (!path || busy) return;
			busy = true;
			const into = v.segments(i);
			const started = performance.now();
			expandFolder(path)
				.then((result) => {
					// 等的时候又测了一次、或者回到了演示卷:这份结果已经不是眼前这块卷的了
					if (engine.volume !== v) return;
					const focus = v.segments(engine.getSnapshot().focus);
					engine.replaceVolume(volumeOf(result, v.meta.when), focus, []);
					setLast((cur) => (cur ? { ...cur, stats: result.stats } : cur));
					const j = engine.volume.findSegments(into);
					if (j >= 0) engine.goTo(j);
					logger.info(
						{
							ms: Math.round(performance.now() - started),
							nodes: engine.volume.n,
						},
						"expanded a folded folder",
					);
				})
				.catch((err) =>
					toast.error(T.item.expandFailed, { description: errorText(err) }),
				)
				.finally(() => {
					busy = false;
				});
		};
		return () => {
			engine.onExpand = null;
		};
	}, [engine]);

	const subject = state ? (state.select >= 0 ? state.select : state.focus) : -1;

	// 每次渲染现算(很便宜):放进 useMemo 的话,换语言之后要等下一次选中才跟上
	const announce = (() => {
		if (!v || !state) return "";
		const i = state.select >= 0 ? state.select : -1;
		if (i < 0) return "";
		const said = T.iso.announce(
			v.label(i),
			fmt.bytes(v.bytes[i]),
			fmt.pct(v.bytes[i] / Math.max(1, v.bytes[state.focus])),
			state.focus === 0 ? v.meta.name : v.label(state.focus),
		);
		return engine?.canOpen(i) ? `${said}. ${T.iso.announceOpen}` : `${said}.`;
	})();

	const onKey = (e: React.KeyboardEvent) => {
		if (!engine) return;
		// ⌘⌫ 和访达一样:移到废纸篓(先确认)
		if ((e.metaKey || e.ctrlKey) && e.key === "Backspace") {
			if (actions && subject >= 0 && actions.canTrash(subject))
				actions.trash(subject);
			e.preventDefault();
			return;
		}
		const map: Record<string, Parameters<Engine["key"]>[0]> = {
			ArrowLeft: "left",
			ArrowRight: "right",
			ArrowUp: "up",
			ArrowDown: "down",
			Enter: "enter",
			" ": "enter",
			Escape: "back",
			Backspace: "back",
		};
		const k = map[e.key];
		if (k && engine.key(k)) e.preventDefault();
		else if (e.key === "+" || e.key === "=") engine.zoomBy(1.15);
		else if (e.key === "-") engine.zoomBy(1 / 1.15);
	};

	const trashNode = trashing && v && trashing.i < v.n ? trashing.i : -1;
	const trashRule =
		trashNode >= 0 && v && v.claim[trashNode] >= 0
			? ISO_RULES[v.claim[trashNode]]
			: null;
	const denied = last?.stats.denied ?? 0;
	const fullAccess = places.data?.fullDiskAccess ?? true;

	const volumeChip = () => {
		if (!v || v.meta.source === "demo")
			return {
				title: T.iso.chip.demoTitle(
					ISO_VOLUME.host,
					ISO_VOLUME.surveyedAt.replace("T", " "),
				),
				name: `${ISO_VOLUME.name} — ${roleText(ISO_VOLUME.role)} · ${T.iso.chip.demo}`,
				meta: `${ISO_VOLUME.fs} · ${fmt.bytes(ISO_VOLUME.capacity)} · ${ISO_VOLUME.device}`,
			};
		if (v.meta.source === "volume")
			return {
				title: `${v.meta.root ?? ""} · ${v.meta.device}`,
				name: `${v.meta.name} — ${roleText(v.meta.role)}`,
				meta: `${v.meta.fs} · ${fmt.bytes(v.meta.capacity)} · ${T.iso.chip.free(fmt.bytes(v.meta.free ?? 0))}`,
			};
		return {
			title: v.meta.root ?? v.meta.name,
			name: fmt.shortRoot(v.meta.display ?? v.meta.name),
			meta: T.iso.chip.folder(fmt.bytes(v.bytes[0]), roleText(v.meta.role)),
		};
	};
	const chip = volumeChip();
	const menuTarget = menuNode >= 0 && v && menuNode < v.n ? menuNode : -1;

	return (
		<main className="iso-stage" ref={stage} data-phase={state?.phase ?? "boot"}>
			<ContextMenu>
				<ContextMenuTrigger
					render={
						<div
							className="iso-viewport"
							ref={viewport}
							// biome-ignore lint/a11y/noNoninteractiveTabindex: 浮雕本身接受键盘操作
							tabIndex={0}
							role="application"
							aria-label={T.iso.relief}
							onKeyDown={onKey}
							onContextMenu={() => {
								const s = engine?.getSnapshot();
								setMenuNode(s ? (s.hover >= 0 ? s.hover : s.focus) : -1);
							}}
						/>
					}
				>
					<canvas ref={gl} className="iso-gl" />
					<canvas ref={layer} className="iso-layer" />
					{state?.failed && <p className="iso-fail">{T.iso.noWebgl}</p>}
					{scan && (
						<output className="iso-scan">
							<p className="iso-scan-kicker">{T.survey.surveying}</p>
							<p className="iso-scan-name">{scan.label}</p>
							<span className="iso-scan-bar" aria-hidden="true" />
							<p className="iso-scan-read">
								{T.iso.scanRead(
									fmt.exact(scan.progress.files),
									fmt.exact(scan.progress.dirs),
									fmt.bytes(scan.progress.bytes),
								)}
							</p>
							<p className="iso-scan-path">
								{shown(scan.progress.current) || "…"}
							</p>
							<div className="iso-scan-actions">
								<button
									type="button"
									className="iso-btn"
									onClick={() => void stopSurvey(false)}
								>
									{T.survey.stopShow}
								</button>
								<button
									type="button"
									className="iso-btn iso-btn-quiet"
									onClick={() => void stopSurvey(true)}
								>
									{T.common.cancel}
								</button>
							</div>
							<p className="iso-scan-note">{T.survey.privacyNote}</p>
						</output>
					)}
					{preflight && !scan && (
						<div
							className="iso-scan"
							role="dialog"
							aria-labelledby="iso-access-title"
						>
							<p className="iso-scan-kicker">{T.access.kicker}</p>
							<p className="iso-scan-name" id="iso-access-title">
								{preflight.label}
							</p>
							<p className="iso-scan-text">
								{T.access.missing} {T.access.body}
							</p>
							<div className="iso-scan-actions">
								<button
									type="button"
									className="iso-btn"
									onClick={() =>
										openPrivacySettings().catch((err) =>
											toast.error(T.access.open, {
												description: errorText(err),
											}),
										)
									}
								>
									{T.access.open}
								</button>
								<button
									type="button"
									className="iso-btn iso-btn-quiet"
									onClick={() => {
										setAcknowledged(true);
										setPreflight(null);
										void run(preflight);
									}}
								>
									{T.access.anyway}
								</button>
								<button
									type="button"
									className="iso-btn iso-btn-quiet"
									onClick={() => setPreflight(null)}
								>
									{T.common.cancel}
								</button>
							</div>
							<p className="iso-scan-note">{T.access.restart}</p>
						</div>
					)}
					{scanError && !scan && (
						<p className="iso-fail" role="alert">
							{errorText(scanError.error)}
						</p>
					)}
				</ContextMenuTrigger>
				<ContextMenuContent className="iso-menu">
					<ContextMenuGroup>
						{v && menuTarget >= 0 && (
							<ContextMenuLabel>
								{menuTarget === 0 ? v.meta.name : v.label(menuTarget)} ·{" "}
								{fmt.bytes(v.bytes[menuTarget])}
							</ContextMenuLabel>
						)}
						{!actions && <ContextMenuLabel>{T.item.demo}</ContextMenuLabel>}
						{actions && v && menuTarget >= 0 && !v.isReal(menuTarget) && (
							<ContextMenuLabel>{T.item.loose}</ContextMenuLabel>
						)}
						<ContextMenuItem
							disabled={!actions || menuTarget < 0}
							onClick={() => actions?.reveal(menuTarget)}
						>
							{T.item.reveal}
						</ContextMenuItem>
						<ContextMenuItem
							disabled={!actions || menuTarget < 0}
							onClick={() => actions?.copyPath(menuTarget)}
						>
							{T.item.copyPath}
						</ContextMenuItem>
						<ContextMenuSeparator />
						<ContextMenuItem
							variant="destructive"
							disabled={
								!actions || menuTarget < 0 || !actions.canTrash(menuTarget)
							}
							onClick={() => actions?.trash(menuTarget)}
						>
							{T.item.trash}
							<ContextMenuShortcut>⌘⌫</ContextMenuShortcut>
						</ContextMenuItem>
					</ContextMenuGroup>
				</ContextMenuContent>
			</ContextMenu>

			{/* biome-ignore lint/a11y/noStaticElementInteractions: 顶栏是窗口的拖动 / 双击缩放区 */}
			<header
				className="iso-top"
				ref={top}
				onPointerDown={drag.onPointerDown}
				onDoubleClick={drag.onDoubleClick}
			>
				<div className="iso-brand">
					<Mark />
					<span className="iso-word">Isobath</span>
					<span className="iso-tag">{T.iso.tag}</span>
				</div>
				<div className="iso-volume" title={chip.title}>
					<svg viewBox="0 0 16 16" aria-hidden="true">
						{v?.meta.source === "folder" ? (
							<path d="M1.5 4.5h4.5l1.5 1.5h7v6.5h-13z" />
						) : (
							<>
								<rect x="1.5" y="4" width="13" height="8" rx="1.5" />
								<circle cx="11.5" cy="8" r="0.9" />
								<path d="M4 8h4" />
							</>
						)}
					</svg>
					<span className="iso-volume-name">{chip.name}</span>
					<span className="iso-volume-meta">{chip.meta}</span>
				</div>
				<DropdownMenu>
					<DropdownMenuTrigger
						disabled={!engine || !!scan}
						render={
							<button
								type="button"
								className="iso-btn iso-source"
								data-demo={native ? "false" : "true"}
							/>
						}
					>
						{T.survey.label}…
					</DropdownMenuTrigger>
					<DropdownMenuContent align="start" className="iso-menu">
						<DropdownMenuGroup>
							<DropdownMenuLabel>{T.survey.label}</DropdownMenuLabel>
							<DropdownMenuItem
								onClick={() =>
									begin({ target: { kind: "volume" }, label: volumeLabel })
								}
							>
								{volumeLabel}
								<span className="iso-menu-hint">{T.survey.wholeDisk}</span>
							</DropdownMenuItem>
							<DropdownMenuItem
								onClick={() => begin({ target: { kind: "home" }, label: "~" })}
							>
								{T.survey.home}
								<span className="iso-menu-hint">~</span>
							</DropdownMenuItem>
							<DropdownMenuItem onClick={() => void pickFolder()}>
								{T.survey.folder}
							</DropdownMenuItem>
						</DropdownMenuGroup>
						{native && (
							<>
								<DropdownMenuSeparator />
								<DropdownMenuItem onClick={backToDemo}>
									{T.survey.demoVolume}
								</DropdownMenuItem>
							</>
						)}
					</DropdownMenuContent>
				</DropdownMenu>
				<div className="iso-status" data-phase={state?.phase ?? "boot"}>
					<i className="iso-dot" />
					<span className="iso-status-label">
						{done && native && last?.stats.partial
							? T.survey.stopped
							: T.iso.phase[state?.phase ?? "boot"]}
					</span>
					<span className="iso-progress" aria-hidden="true">
						<span
							style={{ width: `${((state?.progress ?? 0) * 100).toFixed(2)}%` }}
						/>
					</span>
					<span className="iso-status-read">
						{T.iso.statusRead(
							fmt.clock(state?.elapsed ?? 0),
							fmt.count(state?.files ?? 0),
						)}
					</span>
					{done && native && denied > 0 && (
						<button
							type="button"
							className="iso-chip"
							title={T.survey.unreadableHint}
							onClick={() =>
								fullAccess ? undefined : void openPrivacySettings()
							}
						>
							{T.survey.unreadable(fmt.count(denied))}
							{!fullAccess && <em>{T.access.grant}</em>}
						</button>
					)}
					{state && !done ? (
						<button
							type="button"
							className="iso-btn"
							onClick={() => engine?.skip()}
						>
							{T.iso.skip}
						</button>
					) : native && last ? (
						<button
							type="button"
							className="iso-btn"
							disabled={!!scan}
							onClick={() => void run(last)}
						>
							{T.survey.again}
						</button>
					) : (
						<button
							type="button"
							className="iso-btn"
							disabled={!engine}
							onClick={() => engine?.startReplay(ISO_VOLUME.replaySeconds)}
						>
							{T.iso.replay}
						</button>
					)}
				</div>
				<LanguageMenu />
			</header>

			<div className="iso-tools" ref={tools}>
				<div className="iso-tools-row">
					<Segmented
						name="lens"
						label={T.iso.lens.label}
						options={LENSES.map((key) => ({ key, label: T.iso.lens[key] }))}
						value={state?.lens ?? "survey"}
						onChange={(l) => engine?.setLens(l)}
						disabled={!engine}
					/>
					<Segmented
						name="view"
						label={T.iso.view.label}
						options={VIEWS.map((key) => ({ key, label: T.iso.view[key] }))}
						value={state?.view ?? "orbit"}
						onChange={(m) => engine?.setMode(m)}
						disabled={!engine}
					/>
					<div className="iso-zoom">
						<button
							type="button"
							aria-label={T.iso.zoomOut}
							onClick={() => engine?.zoomBy(1 / 1.2)}
						>
							−
						</button>
						<button
							type="button"
							aria-label={T.iso.zoomIn}
							onClick={() => engine?.zoomBy(1.2)}
						>
							+
						</button>
						<button
							type="button"
							aria-label={T.iso.resetCamera}
							onClick={() => engine?.resetCamera()}
						>
							⟲
						</button>
					</div>
				</div>
				<Legend lens={state?.lens ?? "survey"} />
			</div>

			<aside className="iso-left" ref={left}>
				{v && state && (
					<SearchBox
						key={state.version}
						volume={v}
						state={state}
						engine={engine as Engine}
					/>
				)}
				{v && state ? (
					<FocusPanel
						volume={v}
						state={state}
						engine={engine as Engine}
						actions={actions}
					/>
				) : (
					<div className="iso-panel iso-shell" />
				)}
			</aside>

			<aside className="iso-right" ref={right}>
				{v && state ? (
					done ? (
						<FindingsPanel
							key={state.version}
							volume={v}
							state={state}
							engine={engine as Engine}
						/>
					) : (
						<SurveyPanel volume={v} state={state} />
					)
				) : (
					<div className="iso-panel iso-shell" />
				)}
			</aside>

			<footer className="iso-bottom" ref={bottom}>
				<div className="iso-bottom-left">
					{v && state && (
						<Crumbs volume={v} state={state} engine={engine as Engine} />
					)}
					<p className="iso-hint">
						{T.iso.hint}
						{native ? ` · ${T.survey.rightClick}` : ""}
					</p>
				</div>
				{v && state ? (
					<AgeStrata volume={v} state={state} engine={engine as Engine} />
				) : (
					<div className="iso-strata" />
				)}
				<dl className="iso-telemetry">
					<div>
						<dt>{T.iso.telemetry.frame}</dt>
						<dd>
							{(state?.fps ?? 0).toFixed(0)} fps ·{" "}
							{(state?.frameMs ?? 0).toFixed(1)} ms
						</dd>
					</div>
					<div>
						<dt>{T.iso.telemetry.sectors}</dt>
						<dd>{fmt.exact(state?.sectors ?? 0)}</dd>
					</div>
					<div>
						<dt>{T.iso.telemetry.buffer}</dt>
						<dd>{state?.resolution ?? "—"}</dd>
					</div>
				</dl>
			</footer>

			<AlertDialog
				open={trashNode >= 0}
				onOpenChange={(open) => {
					if (!open && !trashing?.busy) setTrashing(null);
				}}
			>
				<AlertDialogContent className="iso-dialog">
					{v && trashNode >= 0 && (
						<>
							<AlertDialogHeader>
								<AlertDialogTitle>
									{T.trash.title(v.name[trashNode])}
								</AlertDialogTitle>
								<AlertDialogDescription>
									<span className="iso-dialog-path">{v.path(trashNode)}</span>
									<span className="iso-dialog-size">
										{T.trash.size(
											fmt.bytes(v.bytes[trashNode]),
											fmt.count(v.files[trashNode]),
											v.files[trashNode],
										)}
									</span>
									{trashRule && (
										<span
											className="iso-dialog-rule"
											data-risk={trashRule.risk}
											title={riskCopy(trashRule.risk).hint}
										>
											{T.trash.rule(
												ruleCopy(trashRule).title,
												riskCopy(trashRule.risk).label,
											)}
										</span>
									)}
									<span>{T.trash.space}</span>
								</AlertDialogDescription>
							</AlertDialogHeader>
							<AlertDialogFooter>
								<AlertDialogCancel disabled={trashing?.busy}>
									{T.common.cancel}
								</AlertDialogCancel>
								<AlertDialogAction
									variant="destructive"
									disabled={trashing?.busy}
									onClick={() => void confirmTrash()}
								>
									{trashing?.busy ? T.trash.working : T.trash.confirm}
								</AlertDialogAction>
							</AlertDialogFooter>
						</>
					)}
				</AlertDialogContent>
			</AlertDialog>

			<p className="iso-sr" aria-live="polite">
				{announce}
			</p>
		</main>
	);
}
