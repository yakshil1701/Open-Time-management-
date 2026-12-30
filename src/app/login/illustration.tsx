// The picture beside the sign-in form on wide screens, and a short banner above it on phones (`banner`: framed on the two people):
// someone at work with a laptop and a cook carrying a tray, among soft shapes and leaves. A flat drawing, no outlines. Decorative.
const C = {
  pine: "#1f4e8c", pine2: "#3568a8", lobby: "#14263f", sage: "#a9c4e6", mint: "#d6e3f4", mist: "#eef2f8", cream: "#f8f3e6",
  teal: "#2f8f83", teal2: "#277a70", tealSoft: "#cfe3ef", leaf: "#4f9b7a", brass: "#d1ab55", coral: "#e9866c",
  skin1: "#8d5a3b", skin2: "#f1c7a3", hair1: "#2b1d16", hair2: "#6b4128", silver: "#c9d1dc", denim: "#1e3557",
};

// One leaf, pointing up from (0, 0); place it with a transform.
const Leaf = ({ t, fill, s = 1 }: { t: string; fill: string; s?: number }) => (
  <path transform={`${t} scale(${s})`} fill={fill} d="M0 0C14-10 22-34 0-62C-22-34-14-10 0 0Z" />
);

export function Illustration({ banner }: { banner?: boolean }) {
  return (
    <div aria-hidden className={`relative overflow-hidden ${banner ? "h-52 lg:hidden" : "hidden aspect-[4/5] lg:block"}`} style={{ background: `linear-gradient(160deg, ${C.mist}, ${C.mint})` }}>
      <svg viewBox={banner ? "28 40 354 432" : "0 0 400 500"} preserveAspectRatio={banner ? "xMidYMid meet" : "xMidYMid slice"} className="absolute inset-0 h-full w-full">
        {/* Soft shapes behind */}
        <path fill={C.sage} opacity=".45" d="M70 250C60 170 130 112 210 118C300 124 362 180 352 268C342 352 282 414 196 410C108 406 80 330 70 250Z" />
        <path fill={C.tealSoft} d="M262 60C306 46 352 70 360 112C368 152 336 180 298 176C256 172 226 146 228 112C230 86 240 67 262 60Z" />
        <circle cx="88" cy="104" r="16" fill={C.brass} opacity=".85" />
        <circle cx="330" cy="236" r="5" fill={C.coral} />
        <circle cx="58" cy="196" r="4" fill={C.teal} />
        <circle cx="356" cy="320" r="4" fill={C.brass} />
        <ellipse cx="200" cy="462" rx="170" ry="14" fill={C.sage} opacity=".5" />

        {/* Plants */}
        <Leaf t="translate(48 462) rotate(-28)" fill={C.leaf} s={1.2} />
        <Leaf t="translate(52 462) rotate(4)" fill={C.pine} s={1.5} />
        <Leaf t="translate(56 462) rotate(34)" fill={C.teal} s={1.1} />
        <Leaf t="translate(354 462) rotate(-24)" fill={C.pine2} s={1.7} />
        <Leaf t="translate(358 462) rotate(12)" fill={C.leaf} s={1.3} />
        <Leaf t="translate(362 462) rotate(40)" fill={C.teal2} s={1} />
        <Leaf t="translate(40 300) rotate(-50)" fill={C.sage} s={0.6} />
        <Leaf t="translate(372 140) rotate(30)" fill={C.leaf} s={0.55} />

        {/* A desk worker, with a laptop */}
        <path fill={C.denim} d="M100 300H160L157 446H134L130 334L126 446H103Z" />
        <ellipse cx="114" cy="449" rx="17" ry="7" fill="#fff" />
        <ellipse cx="146" cy="449" rx="17" ry="7" fill="#fff" />
        <path fill={C.teal} d="M98 214Q130 198 162 214L168 304Q130 314 92 304Z" />
        <rect x="122" y="192" width="16" height="16" rx="5" fill={C.skin1} />
        <circle cx="132" cy="146" r="13" fill={C.hair1} />
        <circle cx="130" cy="178" r="25" fill={C.skin1} />
        <path fill={C.hair1} d="M104 178C102 150 154 146 156 174C146 162 120 160 104 178Z" />
        <circle cx="122" cy="181" r="2.4" fill={C.hair1} />
        <circle cx="139" cy="181" r="2.4" fill={C.hair1} />
        <path d="M124 191Q130 196 136 191" fill="none" stroke={C.hair1} strokeWidth="2" strokeLinecap="round" />
        <path fill={C.teal2} d="M98 216C86 232 88 240 100 250L110 246C105 238 105 230 110 222Z" />
        <path fill={C.teal2} d="M162 216C174 232 172 240 160 250L150 246C155 238 155 230 150 222Z" />
        <rect x="98" y="233" width="66" height="12" rx="3" fill={C.silver} />
        <rect x="98" y="241" width="66" height="4" rx="1.5" fill="#a9b4c4" />
        <circle cx="131" cy="237.5" r="2" fill="#fff" opacity=".8" />
        <circle cx="103" cy="247" r="8" fill={C.skin1} />
        <circle cx="157" cy="247" r="8" fill={C.skin1} />

        {/* A cook, in a tall hat and an apron, carrying a covered tray */}
        <path fill={C.lobby} d="M244 320H308L304 446H281L276 350L271 446H248Z" />
        <ellipse cx="260" cy="449" rx="16" ry="6" fill={C.pine} />
        <ellipse cx="292" cy="449" rx="16" ry="6" fill={C.pine} />
        <path fill={C.cream} d="M242 214Q276 198 310 214L314 328Q276 338 238 328Z" />
        <path fill={C.coral} d="M254 262H298L304 384Q276 394 248 384Z" />
        <path d="M256 262L262 208M296 262L290 208" stroke={C.coral} strokeWidth="5" strokeLinecap="round" />
        <rect x="260" y="292" width="32" height="22" rx="5" fill="#fff" opacity=".35" />
        <rect x="268" y="190" width="16" height="16" rx="5" fill={C.skin2} />
        <circle cx="276" cy="172" r="25" fill={C.skin2} />
        <path fill={C.hair2} d="M251 172C250 152 302 152 301 172C296 164 290 161 276 161S256 164 251 172Z" />
        <circle cx="268" cy="176" r="2.4" fill={C.hair1} />
        <circle cx="285" cy="176" r="2.4" fill={C.hair1} />
        <path d="M270 186Q276 191 282 186" fill="none" stroke={C.hair1} strokeWidth="2" strokeLinecap="round" />
        <path fill="#fff" d="M254 158V136C238 132 240 108 258 110C262 96 290 96 294 110C312 108 314 132 298 136V158Q276 151 254 158Z" />
        <path fill={C.silver} d="M254 158V150Q276 143 298 150V158Q276 151 254 158Z" />
        <path fill={C.cream} d="M244 216C232 250 232 286 240 316L252 314C247 286 248 252 257 226Z" />
        <circle cx="246" cy="318" r="8" fill={C.skin2} />
        <path fill={C.cream} d="M308 216C324 208 334 196 338 180L350 185C346 206 332 222 314 230Z" />
        <circle cx="345" cy="178" r="8" fill={C.skin2} />
        <rect x="312" y="164" width="66" height="6" rx="3" fill={C.silver} />
        <path fill={C.silver} d="M320 164A25 25 0 0 1 370 164Z" />
        <circle cx="345" cy="137" r="4" fill={C.brass} />
        <path fill={C.brass} d="M372 100L375 108L383 111L375 114L372 122L369 114L361 111L369 108Z" />
        <path fill={C.brass} opacity=".7" d="M328 98L330 103L335 105L330 107L328 112L326 107L321 105L326 103Z" />
      </svg>
    </div>
  );
}
