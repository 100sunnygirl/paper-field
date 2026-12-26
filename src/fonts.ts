// Self-hosted fonts (SIL OFL 1.1, via @fontsource): the CSP allows no remote
// font or style origins. Only weights the CSS uses (400/500/600/700). Chinese uses system fonts:
// Noto Sans SC 400+700 added ~11.5 MB to dist/, over the 5 MB budget.
import "@fontsource/inter/latin-400.css";
import "@fontsource/inter/latin-500.css";
import "@fontsource/inter/latin-600.css";
import "@fontsource/inter/latin-700.css";
// Metric-matched stand-in used until Inter arrives, so the swap does not reflow lines.
import "./styles/font-fallback.css";
