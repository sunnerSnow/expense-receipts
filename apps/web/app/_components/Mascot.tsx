import { useId } from "react";

/**
 * 小幫手:一張有臉的收據(「會議小幫手」方案 A 的手繪語言,換成這個工具的主角)。
 *
 * 純 SVG + CSS 動畫,不需要任何 client 端程式 —— 所以 server component 也能直接用。
 * 動作由 `pose` 決定(樣式在 globals.css 的 `.mascot`):
 * - hello:揮手打招呼(載入時揮幾下就停)
 * - busy:拿鉛筆一直寫,用在「辨識中」
 *
 * 線條顏色寫死成墨黑:它一律放在黃色或淺色的底上(登入頁、黃色圓底),
 * 不跟著深色主題翻轉 —— 翻成白線白底就看不到臉了。
 *
 * 插圖本身是裝飾,旁邊一定有文字說明同一件事,所以對輔助科技隱藏。
 */
export function Mascot({ pose = "hello" }: { pose?: "hello" | "busy" }) {
  // 同一頁可能出現不只一隻,濾鏡的 id 不能撞
  const wobble = useId();

  return (
    <svg className="mascot" data-pose={pose} viewBox="20 20 240 232" aria-hidden="true">
      <defs>
        {/* 讓直線微微抖動,看起來像手畫的 */}
        <filter id={wobble} x="-5%" y="-5%" width="110%" height="110%">
          <feTurbulence type="fractalNoise" baseFrequency=".035" numOctaves="2" seed="7" />
          <feDisplacementMap in="SourceGraphic" scale="3" />
        </filter>
      </defs>
      <g
        filter={`url(#${wobble})`}
        stroke="#232323"
        strokeWidth="5"
        strokeLinecap="round"
        strokeLinejoin="round"
        fill="none"
      >
        {/* 腳 */}
        <path d="M124 208 L120 236 L106 238" />
        <path d="M162 206 L166 234 L180 234" />

        {/* 左手:揮手 */}
        <g className="mascot-arm-wave">
          <path d="M90 136 C68 132 54 116 56 94" strokeWidth="17" />
          <path d="M90 136 C68 132 54 116 56 94" stroke="#fff" strokeWidth="8" />
          <circle cx="56" cy="88" r="11" fill="#fff" />
          <path d="M49 78 l-5 -10 M57 75 l0 -11 M65 78 l5 -9" strokeWidth="3.5" />
        </g>

        {/* 身體:一張底邊撕成鋸齒的收據 */}
        <path
          d="M84 44 L184 36 L192 196 L182 208 L172 198 L162 210 L152 200 L142 212 L132 201 L122 213 L112 203 L102 214 L92 204 Z"
          fill="#fff"
        />
        {/* 收據上的字 */}
        <path d="M104 62 L166 57 M106 76 L140 73" strokeWidth="4" />
        <path d="M148 180 L180 177" stroke="#19DFA0" strokeWidth="10" />
        <path d="M108 166 L138 164 M152 163 L178 161 M108 183 L130 181 M148 180 L180 177" strokeWidth="3.5" />

        {/* 臉 */}
        <ellipse cx="108" cy="128" rx="10" ry="6" fill="#19DFA0" stroke="none" opacity=".8" />
        <ellipse cx="176" cy="123" rx="10" ry="6" fill="#19DFA0" stroke="none" opacity=".8" />
        <circle cx="122" cy="112" r="6.5" fill="#232323" stroke="none" />
        <circle cx="160" cy="109" r="6.5" fill="#232323" stroke="none" />
        <path d="M128 130 Q144 146 162 127" strokeWidth="4" />

        {/* 右手拿鉛筆 */}
        <path d="M190 150 C210 150 220 138 218 122" strokeWidth="17" />
        <path d="M190 150 C210 150 220 138 218 122" stroke="#fff" strokeWidth="8" />
        <g className="mascot-pencil">
          <path d="M208 120 L232 58 L244 62 L220 124 Z" fill="#9784FF" />
          <path d="M232 58 L241 40 L244 62" fill="#fff" />
          <path d="M208 120 L211 133 L220 124" fill="#232323" />
        </g>
        <circle cx="217" cy="120" r="11" fill="#fff" />
      </g>
    </svg>
  );
}

/** 小幫手的頭像:導覽列與登入頁的標誌用。只有臉,縮到很小也認得出來 */
export function MascotFace() {
  return (
    <svg viewBox="0 0 48 48" aria-hidden="true">
      <path
        d="M11 6 L37 5 L39 38 L35 42 L31 38 L27 42.5 L23 38.5 L19 43 L15 39 L12 42 Z"
        fill="#fff"
        stroke="#232323"
        strokeWidth="3"
        strokeLinejoin="round"
      />
      <path d="M17 12.5 L31 12" stroke="#232323" strokeWidth="2.4" strokeLinecap="round" />
      <circle cx="19.5" cy="22" r="2.6" fill="#232323" />
      <circle cx="30" cy="21.5" r="2.6" fill="#232323" />
      <path
        d="M20 28.5 q5 4.5 10 -0.5"
        fill="none"
        stroke="#232323"
        strokeWidth="2.6"
        strokeLinecap="round"
      />
    </svg>
  );
}
