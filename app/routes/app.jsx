import { Outlet, useLoaderData, useRouteError, useNavigate, useLocation } from "react-router";
import { boundary } from "@shopify/shopify-app-react-router/server";
import { AppProvider } from "@shopify/shopify-app-react-router/react";
import { authenticate } from "../shopify.server";

export const loader = async ({ request }) => {
  await authenticate.admin(request);
  // eslint-disable-next-line no-undef
  return { apiKey: process.env.SHOPIFY_API_KEY || "" };
};

// ─── Shared design tokens (exported so pages can import if needed) ─────────────
export const T = {
  bg:        "#0a0a0a",
  surface:   "#111111",
  surface2:  "#161616",
  surface3:  "#1e1e1e",
  border:    "rgba(237,224,200,0.08)",
  borderSolid: "#2a2a2a",
  accent:    "#C42B2B",
  accentGlow:"rgba(196,43,43,0.15)",
  text:      "#EDE0C8",
  textFaint: "rgba(237,224,200,0.65)",
  textMuted: "rgba(237,224,200,0.38)",
  green:     "#10b981",
  amber:     "#f59e0b",
  blue:      "#60a5fa",
  purple:    "#a78bfa",
  teal:      "#06b6d4",
};

const NAV = [
  { path: "/app",             label: "Dashboard"  },
  { path: "/app/inventory",   label: "Inventory"  },
  { path: "/app/preorders",   label: "Pre-orders" },
  { path: "/app/add-product", label: "Add Product" },
];

// ─── Shared top navigation bar ────────────────────────────────────────────────
function AppBar() {
  const navigate        = useNavigate();
  const { pathname }    = useLocation();
  const onAddProduct    = pathname === "/app/add-product";

  return (
    <div style={{
      display:        "flex",
      alignItems:     "center",
      background:     T.surface,
      borderBottom:   `1px solid ${T.border}`,
      padding:        "0 28px",
      height:         52,
      position:       "sticky",
      top:            0,
      zIndex:         200,
      flexShrink:     0,
    }}>
      {/* Brand mark */}
      <div style={{ display: "flex", alignItems: "center", marginRight: 32 }}>
        <img
          src="/logo.png"
          alt="Vault 151"
          style={{ height: 30, width: "auto", objectFit: "contain", display: "block" }}
        />
      </div>

      {/* Nav tabs */}
      <div style={{ display: "flex", height: "100%", gap: 0 }}>
        {NAV.map(({ path, label }) => {
          const active = path === "/app"
            ? pathname === "/app"
            : pathname.startsWith(path);
          return (
            <button key={path} onClick={() => navigate(path)}
              style={{
                height:       "100%",
                padding:      "0 20px",
                background:   "transparent",
                border:       "none",
                borderBottom: `2px solid ${active ? T.accent : "transparent"}`,
                color:        active ? T.text : T.textFaint,
                fontWeight:   active ? 700 : 500,
                fontSize:     "0.86rem",
                cursor:       "pointer",
                transition:   "all 0.15s",
                letterSpacing:"0.02em",
                outline:      "none",
                whiteSpace:   "nowrap",
              }}
              onMouseEnter={(e) => { if (!active) e.currentTarget.style.color = T.text; }}
              onMouseLeave={(e) => { if (!active) e.currentTarget.style.color = T.textFaint; }}
            >
              {label}
            </button>
          );
        })}
      </div>

      {/* Right: CTA */}
      <div style={{ marginLeft: "auto" }}>
        {!onAddProduct ? (
          <button onClick={() => navigate("/app/add-product")}
            style={{
              padding:       "8px 18px",
              background:    T.accent,
              border:        "none",
              borderRadius:  8,
              color:         "#fff",
              fontWeight:    700,
              fontSize:      "0.82rem",
              cursor:        "pointer",
              letterSpacing: "0.04em",
              boxShadow:     `0 2px 10px ${T.accent}44`,
              transition:    "background 0.15s",
              outline:       "none",
            }}>
            + Add Product
          </button>
        ) : (
          <button onClick={() => navigate("/app")}
            style={{
              padding:      "7px 16px",
              background:   "transparent",
              border:       `1px solid ${T.border}`,
              borderRadius: 8,
              color:        T.textFaint,
              fontWeight:   600,
              fontSize:     "0.82rem",
              cursor:       "pointer",
              outline:      "none",
            }}>
            ← Dashboard
          </button>
        )}
      </div>
    </div>
  );
}

// ─── Root layout ──────────────────────────────────────────────────────────────
export default function App() {
  const { apiKey } = useLoaderData();

  return (
    <AppProvider embedded apiKey={apiKey}>
      {/* Fonts + global reset — matches storefront */}
      <style>{`
        @import url('https://fonts.googleapis.com/css2?family=Barlow+Condensed:wght@600;700;800&family=DM+Sans:wght@400;500;600;700&display=swap');
        *, *::before, *::after { box-sizing: border-box; }
        body, button, input, select, textarea {
          font-family: 'DM Sans', -apple-system, BlinkMacSystemFont, sans-serif !important;
        }
        h1, h2, h3, h4 {
          font-family: 'Barlow Condensed', sans-serif !important;
          letter-spacing: 0.03em;
        }
      `}</style>

      {/* Keep Shopify's sidebar nav for compatibility */}
      <s-app-nav>
        <s-link href="/app">Dashboard</s-link>
        <s-link href="/app/inventory">Inventory</s-link>
        <s-link href="/app/preorders">Pre-orders</s-link>
        <s-link href="/app/add-product">Add Product</s-link>
      </s-app-nav>

      {/* Full-width dark shell */}
      <div style={{
        background:     T.bg,
        minHeight:      "100vh",
        display:        "flex",
        flexDirection:  "column",
      }}>
        <AppBar />
        <div style={{ flex: 1, display: "flex", flexDirection: "column" }}>
          <Outlet />
        </div>
      </div>
    </AppProvider>
  );
}

export function ErrorBoundary() {
  return boundary.error(useRouteError());
}

export const headers = (headersArgs) => boundary.headers(headersArgs);
