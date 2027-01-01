import type { ReactNode } from "react";

/**
 * 术语示意图（v91，需求 F-9.1 的最后一块）
 *
 * 为什么是画出来的，而不是 20 张图片：
 * ① 词典 20 条 + 正文浮层到处都会用到，20 张位图要么拖慢首屏，要么得再做懒加载那套；
 * ② 这些词讲的全是「位置关系」（谁在轴线哪一侧、景别多大、J Cut 里声音早多少），
 *    矢量线条比照片更准，也不会误导人以为那是某部片子的截图；
 * ③ 颜色一律走 CSS 变量，六套皮肤换色不用重画。
 *
 * 每张图都带 role="img" + aria-label：读屏软件念得出「景别：五个框里人从大到小」，
 * 而不是一片空白。
 */

const ACCENT = "var(--accent)";
const BAD = "var(--bad)";
const LINE = "var(--line2)";
const INK2 = "var(--ink2)";
const INK3 = "var(--ink3)";

function Svg({ label, children }: { label: string; children: ReactNode }) {
  return (
    <svg className="term-svg" viewBox="0 0 168 96" role="img" aria-label={label} preserveAspectRatio="xMidYMid meet">
      {children}
    </svg>
  );
}

/** 一个取景框 */
function Frame({ x = 8, y = 8, w = 152, h = 80, dash = false }: { x?: number; y?: number; w?: number; h?: number; dash?: boolean }) {
  return <rect x={x} y={y} width={w} height={h} rx={4} fill="none" stroke={LINE} strokeWidth={1.2} strokeDasharray={dash ? "3 3" : undefined} />;
}

/** 火柴人：cx 中心，top 头顶 y，scale 缩放（1 ≈ 20px 高） */
function Stick({ cx, top, scale = 1, color = INK2 }: { cx: number; top: number; scale?: number; color?: string }) {
  const head = 2.6 * scale;
  const neck = top + head * 2;
  const hip = neck + 7 * scale;
  const spread = 5 * scale;
  return (
    <g stroke={color} strokeWidth={1.2 * Math.min(scale, 1.6)} fill="none" strokeLinecap="round">
      <circle cx={cx} cy={top + head} r={head} />
      <path d={`M${cx} ${neck} V${hip}`} />
      <path d={`M${cx - spread} ${neck + 2 * scale} H${cx + spread}`} />
      <path d={`M${cx} ${hip} L${cx - spread} ${hip + 7 * scale}`} />
      <path d={`M${cx} ${hip} L${cx + spread} ${hip + 7 * scale}`} />
    </g>
  );
}

function Arr({ from, to, color = ACCENT, dash = false }: { from: [number, number]; to: [number, number]; color?: string; dash?: boolean }) {
  return (
    <g>
      <path
        d={`M${from[0]} ${from[1]} L${to[0]} ${to[1]}`}
        stroke={color}
        strokeWidth={1.3}
        strokeDasharray={dash ? "3 3" : undefined}
        markerEnd="url(#td-arr)"
        fill="none"
      />
    </g>
  );
}

/** 箭头标记只声明一次（同一页面多次内联同 id 也能各自生效） */
function Defs() {
  return (
    <defs>
      <marker id="td-arr" viewBox="0 0 8 8" refX="7" refY="4" markerWidth="5" markerHeight="5" orient="auto">
        <path d="M0 0 L8 4 L0 8 z" fill={ACCENT} />
      </marker>
    </defs>
  );
}

/* =========================== 20 个词各自的画法 =========================== */

function ShotSize() {
  // 五个框里人越来越大：大远景 → 特写
  const sizes = [2.2, 3.4, 4.6, 6, 7.6];
  return (
    <Svg label="景别：五个取景框并排，从大远景到特写，画面里的人越来越大">
      <Defs />
      {sizes.map((r, i) => {
        const x = 8 + i * 31;
        const h = 58;
        const y = 16;
        return (
          <g key={i}>
            <rect x={x} y={y} width={26} height={h} rx={3} fill="none" stroke={i === sizes.length - 1 ? ACCENT : LINE} strokeWidth={1.1} />
            <circle cx={x + 13} cy={y + h / 2 - r} r={r} fill="none" stroke={i === sizes.length - 1 ? ACCENT : INK2} strokeWidth={1.1} />
            <path d={`M${x + 13 - r * 1.6} ${y + h / 2 + r * 0.5} H${x + 13 + r * 1.6}`} stroke={i === sizes.length - 1 ? ACCENT : INK2} strokeWidth={1.1} />
          </g>
        );
      })}
      <text x={84} y={86} textAnchor="middle" fontSize={7.5} fill={INK3}>
        远 → 特
      </text>
    </Svg>
  );
}

function CloseUp() {
  return (
    <Svg label="特写：画面只框住一张脸，背景是虚化的光斑">
      <Defs />
      <Frame x={30} y={10} w={108} h={72} />
      {[
        [48, 26],
        [72, 20],
        [104, 28],
        [120, 46],
        [56, 62],
        [96, 66],
        [124, 70],
      ].map(([cx, cy], i) => (
        <circle key={i} cx={cx} cy={cy} r={5 + (i % 3) * 2} fill={INK3} opacity={0.16} />
      ))}
      <circle cx={84} cy={44} r={19} fill="none" stroke={ACCENT} strokeWidth={1.4} />
      <path d="M65 44 q3.5 -6 7 0" stroke={ACCENT} strokeWidth={1.1} fill="none" />
      <path d="M96 44 q3.5 -6 7 0" stroke={ACCENT} strokeWidth={1.1} fill="none" />
      <path d="M76 56 q8 5 16 0" stroke={ACCENT} strokeWidth={1.1} fill="none" />
      <text x={84} y={86} textAnchor="middle" fontSize={7.5} fill={INK3}>
        脸占满画面
      </text>
    </Svg>
  );
}

function WideShot() {
  return (
    <Svg label="全景：人物全身和环境一起入画，能看出他在什么空间里">
      <Defs />
      <Frame x={16} y={12} w={136} h={66} />
      <path d="M16 64 H152" stroke={LINE} strokeWidth={1.1} />
      <rect x={28} y={34} width={16} height={30} fill="none" stroke={INK3} strokeWidth={1} />
      <rect x={124} y={40} width={14} height={24} fill="none" stroke={INK3} strokeWidth={1} />
      <Stick cx={84} top={20} scale={1.3} color={ACCENT} />
      <text x={84} y={88} textAnchor="middle" fontSize={7.5} fill={INK3}>
        全身 + 环境
      </text>
    </Svg>
  );
}

function CameraPos() {
  // 俯视：一个人 + 三个机位
  return (
    <Svg label="机位：俯视看同一个人，正面、侧面、背面三个机位拍到的画面完全不同">
      <Defs />
      <circle cx={84} cy={46} r={7} fill="none" stroke={ACCENT} strokeWidth={1.3} />
      <circle cx={84} cy={44} r={2.4} fill={ACCENT} />
      {(
        [
          [84, 84],
          [140, 46],
          [84, 14],
        ] as [number, number][]
      ).map(([x, y], i) => (
        <g key={i}>
          <rect x={x - 7} y={y - 4.5} width={14} height={9} rx={2} fill="none" stroke={INK2} strokeWidth={1.1} />
          <text x={x} y={y + 2.6} textAnchor="middle" fontSize={6.5} fill={INK3}>
            {["正", "侧", "背"][i]}
          </text>
        </g>
      ))}
      <path d="M84 74 V58" stroke={LINE} strokeWidth={1} strokeDasharray="3 3" />
      <path d="M130 46 H98" stroke={LINE} strokeWidth={1} strokeDasharray="3 3" />
      <path d="M84 24 V36" stroke={LINE} strokeWidth={1} strokeDasharray="3 3" />
    </Svg>
  );
}

function LowAngle() {
  return (
    <Svg label="仰拍：机位在地面高度向上拍，人物显得高大压人">
      <Defs />
      <path d="M10 78 H158" stroke={LINE} strokeWidth={1.1} />
      <Stick cx={70} top={16} scale={1.5} color={INK2} />
      <rect x={120} y={64} width={13} height={9} rx={2} fill="none" stroke={ACCENT} strokeWidth={1.2} />
      <Arr from={[124, 62]} to={[96, 34]} />
      <text x={134} y={86} textAnchor="middle" fontSize={7} fill={INK3}>
        低机位
      </text>
    </Svg>
  );
}

function HighAngle() {
  return (
    <Svg label="俯拍：机位高过人物向下拍，人物显得小、被观看">
      <Defs />
      <path d="M10 78 H158" stroke={LINE} strokeWidth={1.1} />
      <Stick cx={70} top={38} scale={1.1} color={INK2} />
      <rect x={120} y={12} width={13} height={9} rx={2} fill="none" stroke={ACCENT} strokeWidth={1.2} />
      <Arr from={[124, 24]} to={[90, 46]} />
      <text x={134} y={88} textAnchor="middle" fontSize={7} fill={INK3}>
        高机位
      </text>
    </Svg>
  );
}

function Focal() {
  return (
    <Svg label="焦段：广角视角宽、边缘会变形；长焦视角窄，把背景压到人物后面">
      <Defs />
      <path d="M10 12 V84" stroke={LINE} strokeWidth={1.1} />
      <path d="M84 12 V84" stroke={LINE} strokeWidth={1} strokeDasharray="3 3" />
      <path d="M14 16 L74 40 V60 L14 84" fill="none" stroke={ACCENT} strokeWidth={1.2} />
      <text x={44} y={92} textAnchor="middle" fontSize={7} fill={INK3}>
        广角 24mm
      </text>
      <path d="M90 30 L148 42 V54 L90 66" fill="none" stroke={ACCENT} strokeWidth={1.2} />
      {[132, 137, 142, 147].map((x, i) => (
        <path key={i} d={`M${x} 40 V58`} stroke={INK3} strokeWidth={0.9} opacity={0.7} />
      ))}
      <text x={122} y={92} textAnchor="middle" fontSize={7} fill={INK3}>
        长焦 135mm
      </text>
    </Svg>
  );
}

function Dof() {
  return (
    <Svg label="景深：只有主体所在的窄区间是清楚的，前后都虚">
      <Defs />
      <path d="M12 62 H156" stroke={LINE} strokeWidth={1.1} />
      <path d="M12 34 H64" stroke={INK3} strokeWidth={1.6} strokeDasharray="2 4" opacity={0.55} />
      <path d="M64 34 H96" stroke={ACCENT} strokeWidth={2.4} />
      <path d="M96 34 H156" stroke={INK3} strokeWidth={1.6} strokeDasharray="2 4" opacity={0.55} />
      <Stick cx={80} top={36} scale={1} color={ACCENT} />
      <text x={30} y={30} fontSize={7} fill={INK3}>
        虚
      </text>
      <text x={72} y={30} fontSize={7} fill={ACCENT}>
        清晰
      </text>
      <text x={132} y={30} fontSize={7} fill={INK3}>
        虚
      </text>
      <text x={84} y={84} textAnchor="middle" fontSize={7} fill={INK3}>
        浅景深 = 注意力被锁住
      </text>
    </Svg>
  );
}

function Aperture() {
  const items: [number, number, string][] = [
    [36, 26, "f/1.8"],
    [84, 18, "f/4"],
    [126, 11, "f/8"],
  ];
  return (
    <Svg label="光圈：数字越小，开口越大，进光越多、景深越浅">
      <Defs />
      {items.map(([cx, r, label], i) => (
        <g key={i}>
          <circle cx={cx} cy={44} r={r + 3} fill="none" stroke={LINE} strokeWidth={1} />
          <circle cx={cx} cy={44} r={r} fill="none" stroke={ACCENT} strokeWidth={1.4} />
          <text x={cx} y={84} textAnchor="middle" fontSize={7.2} fill={INK3}>
            {label}
          </text>
        </g>
      ))}
    </Svg>
  );
}

function Composition() {
  return (
    <Svg label="构图：主体放在左三分之一，视线方向留出空白">
      <Defs />
      <Frame x={12} y={12} w={144} h={64} />
      <Stick cx={52} top={26} scale={1.2} color={ACCENT} />
      <path d="M76 44 H132" stroke={INK3} strokeWidth={1} strokeDasharray="3 4" />
      <Arr from={[96, 44]} to={[132, 44]} color={INK3} />
      <text x={84} y={88} textAnchor="middle" fontSize={7} fill={INK3}>
        视线往哪边，就留空给哪边
      </text>
    </Svg>
  );
}

function Thirds() {
  return (
    <Svg label="三分法：画面横竖各切三份，主体落在交叉点上">
      <Defs />
      <Frame x={12} y={10} w={144} h={68} />
      {[60, 108].map((x) => (
        <path key={x} d={`M${x} 10 V78`} stroke={LINE} strokeWidth={1} strokeDasharray="3 3" />
      ))}
      {[33, 55].map((y) => (
        <path key={y} d={`M12 ${y} H156`} stroke={LINE} strokeWidth={1} strokeDasharray="3 3" />
      ))}
      {[
        [60, 33],
        [108, 33],
        [60, 55],
        [108, 55],
      ].map(([cx, cy], i) => (
        <circle key={i} cx={cx} cy={cy} r={1.8} fill={INK3} opacity={0.7} />
      ))}
      <circle cx={60} cy={55} r={9} fill="none" stroke={ACCENT} strokeWidth={1.4} />
      <text x={84} y={90} textAnchor="middle" fontSize={7} fill={INK3}>
        四个交叉点，主体挑一个
      </text>
    </Svg>
  );
}

function Movement() {
  return (
    <Svg label="运镜：机器可以推、拉、摇、移，箭头画在框外">
      <Defs />
      <Frame x={44} y={20} w={80} h={48} />
      <Arr from={[84, 4]} to={[84, 18]} />
      <Arr from={[84, 84]} to={[84, 70]} color={INK3} />
      <path d="M14 44 q-6 0 -6 -6" stroke={INK3} strokeWidth={1.2} fill="none" />
      <Arr from={[22, 44]} to={[42, 44]} />
      <path d="M154 44 q6 0 6 -6" stroke={INK3} strokeWidth={1.2} fill="none" />
      <Arr from={[146, 44]} to={[126, 44]} />
      <text x={84} y={92} textAnchor="middle" fontSize={7} fill={INK3}>
        推 / 拉 / 移
      </text>
    </Svg>
  );
}

function PushPull() {
  const cell = (x: number, y: number, kind: string) => (
    <g key={kind}>
      <rect x={x} y={y} width={68} height={32} rx={3} fill="none" stroke={LINE} strokeWidth={1} />
      <text x={x + 5} y={y + 10} fontSize={6.5} fill={INK3}>
        {kind}
      </text>
    </g>
  );
  return (
    <Svg label="推拉摇移：四格分别画出四种机器运动的方向">
      <Defs />
      {cell(12, 12, "推")}
      <Arr from={[46, 16]} to={[46, 36]} />
      {cell(88, 12, "拉")}
      <Arr from={[122, 38]} to={[122, 20]} color={INK3} />
      {cell(12, 52, "摇")}
      <path d="M46 74 q10 -8 0 -14" stroke={LINE} strokeWidth={1.1} fill="none" />
      <Arr from={[52, 62]} to={[46, 58]} />
      {cell(88, 52, "移")}
      <Arr from={[104, 68]} to={[138, 68]} />
    </Svg>
  );
}

function Axis() {
  return (
    <Svg label="轴线：两人之间那条连线是轴线，机位保持在同侧，位置关系才不会翻">
      <Defs />
      <circle cx={36} cy={44} r={9} fill="none" stroke={INK2} strokeWidth={1.2} />
      <circle cx={132} cy={44} r={9} fill="none" stroke={INK2} strokeWidth={1.2} />
      <path d="M45 44 H123" stroke={ACCENT} strokeWidth={1.3} strokeDasharray="4 3" />
      <text x={84} y={40} textAnchor="middle" fontSize={6.8} fill={ACCENT}>
        轴线
      </text>
      {[62, 106].map((x) => (
        <rect key={x} x={x - 6} y={72} width={12} height={8} rx={2} fill="none" stroke={ACCENT} strokeWidth={1.1} />
      ))}
      <text x={84} y={92} textAnchor="middle" fontSize={7} fill={INK3}>
        机位都在轴线同侧
      </text>
    </Svg>
  );
}

function CrossAxis() {
  return (
    <Svg label="越轴：机位跨到轴线另一侧，两个人的左右位置就颠倒了">
      <Defs />
      <circle cx={36} cy={44} r={9} fill="none" stroke={INK2} strokeWidth={1.2} />
      <circle cx={132} cy={44} r={9} fill="none" stroke={INK2} strokeWidth={1.2} />
      <path d="M45 44 H123" stroke={INK3} strokeWidth={1.2} strokeDasharray="4 3" />
      <rect x={56} y={72} width={12} height={8} rx={2} fill="none" stroke={ACCENT} strokeWidth={1.1} />
      <rect x={112} y={16} width={12} height={8} rx={2} fill="none" stroke={BAD} strokeWidth={1.2} />
      <path d="M118 24 V38" stroke={BAD} strokeWidth={1.2} strokeDasharray="3 2" />
      <path d="M112 34 l8 8 M120 34 l-8 8" stroke={BAD} strokeWidth={1.4} />
      <text x={84} y={92} textAnchor="middle" fontSize={7} fill={BAD}>
        跨过去 = 观众看懵
      </text>
    </Svg>
  );
}

function ShotReverse() {
  return (
    <Svg label="正反打：同一侧的两个机位交替拍两人，剪起来像面对面在说话">
      <Defs />
      <circle cx={40} cy={60} r={10} fill="none" stroke={INK2} strokeWidth={1.2} />
      <circle cx={128} cy={60} r={10} fill="none" stroke={INK2} strokeWidth={1.2} />
      <path d="M50 60 H118" stroke={LINE} strokeWidth={1} strokeDasharray="4 3" />
      <rect x={74} y={16} width={14} height={9} rx={2} fill="none" stroke={ACCENT} strokeWidth={1.1} />
      <rect x={92} y={16} width={14} height={9} rx={2} fill="none" stroke={ACCENT} strokeWidth={1.1} />
      <Arr from={[76, 26]} to={[46, 48]} />
      <Arr from={[104, 26]} to={[124, 48]} />
      <text x={81} y={13} textAnchor="middle" fontSize={6.5} fill={INK3}>
        1
      </text>
      <text x={99} y={13} textAnchor="middle" fontSize={6.5} fill={INK3}>
        2
      </text>
    </Svg>
  );
}

function MatchCut() {
  return (
    <Svg label="匹配剪辑：两个画面里有形状相同的东西，在切点上对齐，剪起来像一件事">
      <Defs />
      <Frame x={10} y={16} w={68} h={52} />
      <Frame x={90} y={16} w={68} h={52} />
      <circle cx={44} cy={42} r={13} fill="none" stroke={INK2} strokeWidth={1.2} />
      <circle cx={124} cy={42} r={13} fill="none" stroke={ACCENT} strokeWidth={1.4} />
      <path d="M84 10 V74" stroke={ACCENT} strokeWidth={1.6} />
      <path d="M44 42 H124" stroke={INK3} strokeWidth={0.9} strokeDasharray="2 3" />
      <text x={84} y={88} textAnchor="middle" fontSize={7} fill={INK3}>
        同形状 · 同位置 · 切
      </text>
    </Svg>
  );
}

function Montage() {
  return (
    <Svg label="蒙太奇：几个不相干的镜头按顺序拼起来，产生新的意思">
      <Defs />
      {[
        [12, "circle"],
        [62, "square"],
        [112, "triangle"],
      ].map(([x, shape], i) => (
        <g key={i}>
          <rect x={Number(x)} y={18} width={44} height={34} rx={3} fill="none" stroke={LINE} strokeWidth={1} />
          {shape === "circle" ? (
            <circle cx={Number(x) + 22} cy={35} r={9} fill="none" stroke={ACCENT} strokeWidth={1.2} />
          ) : shape === "square" ? (
            <rect x={Number(x) + 13} y={26} width={18} height={18} fill="none" stroke={ACCENT} strokeWidth={1.2} />
          ) : (
            <path d={`M${Number(x) + 22} 26 l9 18 h-18 z`} fill="none" stroke={ACCENT} strokeWidth={1.2} />
          )}
        </g>
      ))}
      <path d="M10 64 H158" stroke={LINE} strokeWidth={1} />
      <Arr from={[16, 64]} to={[152, 64]} color={INK3} />
      <text x={84} y={82} textAnchor="middle" fontSize={7} fill={INK3}>
        1 + 1 + 1 &gt; 3
      </text>
    </Svg>
  );
}

function JCut() {
  return (
    <Svg label="J Cut：下一镜的声音先到，画面还没切，声音已经进来了">
      <Defs />
      <text x={8} y={30} fontSize={7} fill={INK3}>
        V
      </text>
      <rect x={20} y={20} width={62} height={13} rx={2} fill="none" stroke={LINE} strokeWidth={1} />
      <rect x={86} y={20} width={70} height={13} rx={2} fill="none" stroke={LINE} strokeWidth={1} />
      <text x={8} y={62} fontSize={7} fill={INK3}>
        A
      </text>
      <rect x={20} y={52} width={44} height={13} rx={2} fill="none" stroke={INK3} strokeWidth={1} />
      <rect x={68} y={52} width={88} height={13} rx={2} fill="none" stroke={ACCENT} strokeWidth={1.3} />
      <path d="M84 16 V72" stroke={ACCENT} strokeWidth={1.1} strokeDasharray="3 3" />
      <text x={70} y={92} fontSize={6.8} fill={ACCENT}>
        声音先入
      </text>
      <text x={84} y={10} textAnchor="middle" fontSize={6.8} fill={INK3}>
        切点
      </text>
    </Svg>
  );
}

function LCut() {
  return (
    <Svg label="L Cut：画面已经切走，前一镜的声音还在延续">
      <Defs />
      <text x={8} y={30} fontSize={7} fill={INK3}>
        V
      </text>
      <rect x={20} y={20} width={62} height={13} rx={2} fill="none" stroke={LINE} strokeWidth={1} />
      <rect x={86} y={20} width={70} height={13} rx={2} fill="none" stroke={LINE} strokeWidth={1} />
      <text x={8} y={62} fontSize={7} fill={INK3}>
        A
      </text>
      <rect x={20} y={52} width={94} height={13} rx={2} fill="none" stroke={ACCENT} strokeWidth={1.3} />
      <rect x={118} y={52} width={38} height={13} rx={2} fill="none" stroke={INK3} strokeWidth={1} />
      <path d="M84 16 V72" stroke={ACCENT} strokeWidth={1.1} strokeDasharray="3 3" />
      <text x={92} y={92} fontSize={6.8} fill={ACCENT}>
        声音拖尾
      </text>
      <text x={84} y={10} textAnchor="middle" fontSize={6.8} fill={INK3}>
        切点
      </text>
    </Svg>
  );
}

const DRAW: Record<string, () => ReactNode> = {
  "t-jingbie": ShotSize,
  "t-teXie": CloseUp,
  "t-quanjing": WideShot,
  "t-jiwei": CameraPos,
  "t-yangpai": LowAngle,
  "t-fupai": HighAngle,
  "t-jiaoduan": Focal,
  "t-jingshen": Dof,
  "t-guangquan": Aperture,
  "t-goutu": Composition,
  "t-sanfenfa": Thirds,
  "t-yunjing": Movement,
  "t-tuilayaoyi": PushPull,
  "t-zhouXian": Axis,
  "t-yuezhou": CrossAxis,
  "t-zhengfanda": ShotReverse,
  "t-pipeijianji": MatchCut,
  "t-mengtaiqi": Montage,
  "t-jcut": JCut,
  "t-lcut": LCut,
};

/** 有示意图的术语 id（验收脚本与词典页据此核对「20 个词一个都没落下」） */
export const DIAGRAM_IDS = Object.keys(DRAW);

/** 词典与浮层共用：拿不到图时给一块说明，而不是空白 */
export function TermDiagram({ id }: { id: string }) {
  const Draw = DRAW[id];
  if (!Draw) {
    return (
      <Svg label="这个词还没有示意图">
        <Frame x={20} y={26} w={128} h={44} dash />
        <text x={84} y={52} textAnchor="middle" fontSize={8} fill={INK3}>
          示意图待补
        </text>
      </Svg>
    );
  }
  return <>{Draw()}</>;
}
