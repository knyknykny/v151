import { useLoaderData, useNavigate } from "react-router";
import { useAppBridge } from "@shopify/app-bridge-react";
import { boundary } from "@shopify/shopify-app-react-router/server";
import { authenticate } from "../shopify.server";

// ─── Loader ──────────────────────────────────────────────────────────────────
export const loader = async ({ request }) => {
  const { admin } = await authenticate.admin(request);

  const now     = new Date();
  const iso     = (d) => d.toISOString().split("T")[0];
  const weekAgo = iso(new Date(now - 7   * 86400000));
  const monAgo  = iso(new Date(now - 30  * 86400000));
  const yearAgo = iso(new Date(now - 365 * 86400000));

  const res = await admin.graphql(`#graphql
    query dashboardData($weekQ: String!, $monthQ: String!, $yearQ: String!) {
      shop { myshopifyDomain }

      products(first: 8, sortKey: CREATED_AT, reverse: true) {
        edges {
          node {
            id title status productType createdAt
            priceRangeV2 { minVariantPrice { amount currencyCode } }
            featuredImage { url }
          }
        }
      }

      singles: collections(first: 1, query: "title:Singles") {
        edges { node { productsCount { count } } }
      }
      graded: collections(first: 1, query: "title:Graded") {
        edges { node { productsCount { count } } }
      }
      sealed: collections(first: 1, query: "title:Sealed") {
        edges { node { productsCount { count } } }
      }

      openOrders: orders(
        first: 20, sortKey: CREATED_AT, reverse: true
        query: "fulfillment_status:unfulfilled financial_status:paid"
      ) {
        edges {
          node {
            id name createdAt displayFulfillmentStatus
            totalPriceSet { shopMoney { amount currencyCode } }
            customer { firstName lastName }
            shippingAddress { city countryCodeV2 }
            lineItems(first: 3) {
              edges {
                node {
                  title quantity
                  variant { product { featuredImage { url } } }
                }
              }
            }
          }
        }
      }

      weekOrders:  orders(first: 250, query: $weekQ)  { edges { node { totalPriceSet { shopMoney { amount currencyCode } } } } }
      monthOrders: orders(first: 250, query: $monthQ) { edges { node { totalPriceSet { shopMoney { amount currencyCode } } } } }
      yearOrders:  orders(first: 250, query: $yearQ)  { edges { node { totalPriceSet { shopMoney { amount currencyCode } } } } }
    }
  `, {
    variables: {
      weekQ:  `financial_status:paid created_at:>=${weekAgo}`,
      monthQ: `financial_status:paid created_at:>=${monAgo}`,
      yearQ:  `financial_status:paid created_at:>=${yearAgo}`,
    },
  });

  const data = await res.json();
  const d    = data.data;
  const sum  = (edges) => edges.reduce((a, e) => a + Number(e.node.totalPriceSet.shopMoney.amount), 0);
  const curr = d.weekOrders.edges[0]?.node.totalPriceSet.shopMoney.currencyCode ?? "GBP";

  return {
    shopHandle: d.shop.myshopifyDomain.replace(".myshopify.com", ""),
    products:   d.products.edges.map((e) => e.node),
    stats: {
      singles: d.singles.edges[0]?.node.productsCount?.count ?? 0,
      graded:  d.graded.edges[0]?.node.productsCount?.count  ?? 0,
      sealed:  d.sealed.edges[0]?.node.productsCount?.count  ?? 0,
    },
    orders:  d.openOrders.edges.map((e) => e.node),
    revenue: {
      currency: curr,
      week:  { amount: sum(d.weekOrders.edges),  count: d.weekOrders.edges.length  },
      month: { amount: sum(d.monthOrders.edges), count: d.monthOrders.edges.length },
      year:  { amount: sum(d.yearOrders.edges),  count: d.yearOrders.edges.length  },
    },
  };
};

// ─── Design tokens ────────────────────────────────────────────────────────────
const T = {
  bg:        "#0a0a0a",
  surface:   "#111111",
  card:      "#161616",
  surface3:  "#1e1e1e",
  border:    "rgba(237,224,200,0.08)",
  accent:    "#C42B2B",
  text:      "#EDE0C8",
  textFaint: "rgba(237,224,200,0.65)",
  muted:     "rgba(237,224,200,0.38)",
  gold:      "#f59e0b",
  green:     "#10b981",
  blue:      "#60a5fa",
  purple:    "#a78bfa",
};

// ─── Helpers ──────────────────────────────────────────────────────────────────
function fmt(amount, currency) {
  return new Intl.NumberFormat("en-GB", { style: "currency", currency: currency || "GBP" }).format(amount);
}
function fmtPrice(p) {
  const v = p.priceRangeV2?.minVariantPrice;
  if (!v) return "—";
  return fmt(Number(v.amount), v.currencyCode);
}
function typeColor(type) {
  const t = (type || "").toLowerCase();
  if (t === "singles") return T.blue;
  if (t === "graded")  return T.gold;
  if (t === "sealed")  return T.green;
  return T.muted;
}
function numId(gid) { return gid.split("/").pop(); }

// ─── Card base style ──────────────────────────────────────────────────────────
const card = {
  background:   T.card,
  border:       `1px solid ${T.border}`,
  borderRadius: 12,
  overflow:     "hidden",
};

// ─── Revenue widget ───────────────────────────────────────────────────────────
function Revenue({ revenue }) {
  const periods = [
    { key: "week",  label: "This Week"  },
    { key: "month", label: "This Month" },
    { key: "year",  label: "This Year"  },
  ];

  return (
    <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr 1fr", gap: 12 }}>
      {periods.map(({ key, label }) => {
        const d = revenue[key];
        return (
          <div key={key} style={{
            ...card,
            overflow: "hidden",
          }}>
            {/* Period title */}
            <div style={{
              padding: "12px 20px",
              borderBottom: `2px solid ${T.accent}`,
              background: T.surface3,
              fontSize: "0.75rem",
              fontWeight: 800,
              letterSpacing: "0.12em",
              textTransform: "uppercase",
              color: "#EDE0C8",
            }}>
              {label}
            </div>
            {/* Stats row */}
            <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr" }}>
              <div style={{
                padding: "18px 20px",
                borderRight: `1px solid ${T.border}`,
              }}>
                <div style={{ fontSize: "1.45rem", fontWeight: 800, color: T.accent, lineHeight: 1, marginBottom: 5 }}>
                  {fmt(d.amount, revenue.currency)}
                </div>
                <div style={{ fontSize: "0.65rem", color: T.muted, textTransform: "uppercase", letterSpacing: "0.1em" }}>
                  Revenue
                </div>
              </div>
              <div style={{ padding: "18px 20px" }}>
                <div style={{ fontSize: "1.45rem", fontWeight: 800, color: T.purple, lineHeight: 1, marginBottom: 5 }}>
                  {d.count}
                </div>
                <div style={{ fontSize: "0.65rem", color: T.muted, textTransform: "uppercase", letterSpacing: "0.1em" }}>
                  Orders
                </div>
              </div>
            </div>
          </div>
        );
      })}
    </div>
  );
}

// ─── Recent products ──────────────────────────────────────────────────────────
function RecentProducts({ products, onOpen, onAddFirst, onViewAll }) {
  return (
    <div style={card}>
      <div style={{
        padding: "14px 20px", borderBottom: `1px solid ${T.border}`,
        display: "flex", justifyContent: "space-between", alignItems: "center",
      }}>
        <span style={{ fontWeight: 700, fontSize: "0.85rem", color: T.text, letterSpacing: "0.05em", textTransform: "uppercase" }}>
          Recently Added
        </span>
        <button onClick={onViewAll} style={{
          background: "none", border: "none", color: T.accent, fontSize: "0.78rem",
          cursor: "pointer", padding: 0, fontWeight: 600,
        }}>
          View all →
        </button>
      </div>

      {products.length === 0 ? (
        <div style={{ padding: "32px 16px", textAlign: "center", color: T.muted, fontSize: "0.9rem" }}>
          No products yet.{" "}
          <button type="button" onClick={onAddFirst}
            style={{ background: "none", border: "none", color: T.accent, cursor: "pointer", fontWeight: 700, padding: 0 }}>
            Add your first card →
          </button>
        </div>
      ) : (
        products.map((p, i) => (
          <div key={p.id} onClick={() => onOpen(p.id)}
            style={{
              display: "flex", alignItems: "center", gap: 10, padding: "10px 16px",
              borderBottom: i < products.length - 1 ? `1px solid ${T.border}` : "none",
              cursor: "pointer", transition: "background 0.15s",
            }}
            onMouseEnter={(e) => (e.currentTarget.style.background = T.surface3)}
            onMouseLeave={(e) => (e.currentTarget.style.background = "transparent")}
          >
            {/* Thumb */}
            <div style={{ width: 36, height: 36, borderRadius: 6, overflow: "hidden", background: T.surface, flexShrink: 0 }}>
              {p.featuredImage
                ? <img src={p.featuredImage.url} alt="" style={{ width: "100%", height: "100%", objectFit: "cover" }} />
                : <div style={{ width: "100%", height: "100%", display: "flex", alignItems: "center", justifyContent: "center", fontSize: "1rem" }}>🃏</div>
              }
            </div>
            {/* Info */}
            <div style={{ flex: 1, minWidth: 0 }}>
              <div style={{ fontWeight: 600, color: T.text, fontSize: "0.82rem", whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}>
                {p.title}
              </div>
              <div style={{ display: "flex", alignItems: "center", gap: 6, marginTop: 2 }}>
                <span style={{
                  padding: "1px 7px", borderRadius: 20, fontSize: "0.64rem", fontWeight: 700,
                  textTransform: "uppercase", letterSpacing: "0.06em",
                  background: typeColor(p.productType) + "1a",
                  color: typeColor(p.productType),
                }}>
                  {p.productType || "—"}
                </span>
                <span style={{ fontSize: "0.68rem", color: p.status === "ACTIVE" ? T.green : T.gold }}>
                  ● {p.status === "ACTIVE" ? "Live" : "Draft"}
                </span>
              </div>
            </div>
            {/* Price */}
            <div style={{ fontWeight: 700, color: T.text, fontSize: "0.84rem", flexShrink: 0 }}>
              {fmtPrice(p)}
            </div>
          </div>
        ))
      )}
    </div>
  );
}

// ─── Unfulfilled orders ───────────────────────────────────────────────────────
function Orders({ orders, shopHandle }) {
  if (orders.length === 0) {
    return (
      <div style={{ ...card, padding: "32px 20px", textAlign: "center" }}>
        <div style={{ fontSize: "2rem", marginBottom: 8 }}>🎉</div>
        <div style={{ color: T.green, fontWeight: 700, fontSize: "0.9rem" }}>All caught up!</div>
        <div style={{ color: T.muted, fontSize: "0.8rem", marginTop: 4 }}>No unfulfilled orders</div>
      </div>
    );
  }

  return (
    <div style={card}>
      <div style={{
        padding: "14px 18px", borderBottom: `1px solid ${T.border}`,
        display: "flex", justifyContent: "space-between", alignItems: "center",
      }}>
        <span style={{ fontWeight: 700, fontSize: "0.85rem", color: T.text, letterSpacing: "0.05em", textTransform: "uppercase" }}>
          Unfulfilled
        </span>
        <span style={{
          background: T.accent + "22", color: T.accent, border: `1px solid ${T.accent}44`,
          fontSize: "0.72rem", fontWeight: 800, padding: "2px 8px", borderRadius: 20,
        }}>
          {orders.length}
        </span>
      </div>

      <div style={{ maxHeight: 520, overflowY: "auto" }}>
        {orders.map((o, i) => {
          const items    = o.lineItems.edges.map((e) => e.node);
          const thumb    = items[0]?.variant?.product?.featuredImage?.url;
          const customer = o.customer ? `${o.customer.firstName ?? ""} ${o.customer.lastName ?? ""}`.trim() : "Guest";
          const city     = o.shippingAddress?.city;
          const total    = fmt(Number(o.totalPriceSet.shopMoney.amount), o.totalPriceSet.shopMoney.currencyCode);
          const orderId  = numId(o.id);
          const adminUrl = `https://admin.shopify.com/store/${shopHandle}/orders/${orderId}`;
          const itemStr  = items.map((it) => it.title + (it.quantity > 1 ? ` ×${it.quantity}` : "")).join(", ");

          return (
            <div key={o.id} style={{
              padding: "14px 18px",
              borderBottom: i < orders.length - 1 ? `1px solid ${T.border}` : "none",
            }}>
              <div style={{ display: "flex", gap: 12, alignItems: "flex-start" }}>
                <div style={{ width: 38, height: 38, borderRadius: 6, overflow: "hidden", background: T.surface, flexShrink: 0 }}>
                  {thumb
                    ? <img src={thumb} alt="" style={{ width: "100%", height: "100%", objectFit: "cover" }} />
                    : <div style={{ width: "100%", height: "100%", display: "flex", alignItems: "center", justifyContent: "center", fontSize: "1rem" }}>📦</div>
                  }
                </div>
                <div style={{ flex: 1, minWidth: 0 }}>
                  <div style={{ display: "flex", justifyContent: "space-between", alignItems: "baseline", marginBottom: 2 }}>
                    <span style={{ fontWeight: 700, color: T.text, fontSize: "0.88rem" }}>{o.name}</span>
                    <span style={{ fontWeight: 700, color: T.text, fontSize: "0.88rem", flexShrink: 0, marginLeft: 8 }}>{total}</span>
                  </div>
                  <div style={{ fontSize: "0.75rem", color: T.textFaint, marginBottom: 2, whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}>
                    {customer}{city ? ` · ${city}` : ""}
                  </div>
                  <div style={{ fontSize: "0.72rem", color: T.muted, whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis", marginBottom: 8 }}>
                    {itemStr}
                  </div>
                  <a href={adminUrl} target="_top" style={{
                    display: "inline-block", padding: "5px 14px", borderRadius: 6,
                    background: T.accent, color: "#fff", fontSize: "0.75rem",
                    fontWeight: 700, textDecoration: "none", letterSpacing: "0.04em",
                  }}>
                    Fulfil + Print Label →
                  </a>
                </div>
              </div>
            </div>
          );
        })}
      </div>

      <div style={{ padding: "12px 18px", borderTop: `1px solid ${T.border}` }}>
        <a href={`https://admin.shopify.com/store/${shopHandle}/orders?fulfillment_status=unfulfilled`}
          target="_top"
          style={{ fontSize: "0.78rem", color: T.accent, textDecoration: "none" }}>
          View all orders →
        </a>
      </div>
    </div>
  );
}

// ─── Stats row ────────────────────────────────────────────────────────────────
function Stats({ stats }) {
  const total = stats.singles + stats.graded + stats.sealed;
  const items = [
    { label: "Total",   value: total,         color: T.purple },
    { label: "Singles", value: stats.singles, color: T.blue   },
    { label: "Graded",  value: stats.graded,  color: T.gold   },
    { label: "Sealed",  value: stats.sealed,  color: T.green  },
  ];
  return (
    <div style={{ display: "grid", gridTemplateColumns: "repeat(4, 1fr)", gap: 10 }}>
      {items.map((it) => (
        <div key={it.label} style={{
          ...card, padding: "16px 20px",
          borderLeft: `3px solid ${it.color}`,
        }}>
          <div style={{ fontSize: "2rem", fontWeight: 800, color: it.color, lineHeight: 1, marginBottom: 4 }}>
            {it.value}
          </div>
          <div style={{ fontSize: "0.7rem", color: T.muted, textTransform: "uppercase", letterSpacing: "0.1em" }}>
            {it.label}
          </div>
        </div>
      ))}
    </div>
  );
}

// ─── Page ─────────────────────────────────────────────────────────────────────
export default function Index() {
  const { products, stats, orders, revenue, shopHandle } = useLoaderData();
  const shopify  = useAppBridge();
  const navigate = useNavigate();

  function openProduct(id) {
    shopify.intents?.invoke?.("edit:shopify/Product", { value: id });
  }

  return (
    <div style={{ background: T.bg, flex: 1 }}>
      {/* ── Page header ────────────────────────────────────────────── */}
      <div style={{
        padding:      "20px 32px",
        borderBottom: `1px solid ${T.border}`,
      }}>
        <h1 style={{ margin: 0, color: "#EDE0C8", fontSize: "1.6rem", fontWeight: 800, letterSpacing: "0.1em", textTransform: "uppercase" }}>
          Dashboard
        </h1>
      </div>

      {/* ── Content ────────────────────────────────────────────────── */}
      <div style={{ padding: "24px 32px", display: "flex", flexDirection: "column", gap: 20 }}>

        {/* Stats */}
        <Stats stats={stats} />

        {/* Two-column layout */}
        <div style={{ display: "grid", gridTemplateColumns: "1fr 320px", gap: 16, alignItems: "start" }}>
          <div style={{ display: "flex", flexDirection: "column", gap: 16 }}>
            <Revenue revenue={revenue} />
            <Orders orders={orders} shopHandle={shopHandle} />
          </div>
          <RecentProducts
            products={products}
            onOpen={openProduct}
            onAddFirst={() => navigate("/app/add-product")}
            onViewAll={() => navigate("/app/inventory")}
          />
        </div>

        {/* Quick actions */}
        <div style={{
          display: "flex", gap: 10, paddingTop: 16,
          borderTop: `1px solid ${T.border}`,
        }}>
          {[
            { label: "View Inventory",   action: () => navigate("/app/inventory"),                                                 },
            { label: "All Orders",       action: () => window.open(`https://admin.shopify.com/store/${shopHandle}/orders`,    "_top") },
            { label: "Shopify Products", action: () => window.open(`https://admin.shopify.com/store/${shopHandle}/products`,  "_top") },
          ].map((btn) => (
            <button key={btn.label} type="button" onClick={btn.action}
              style={{
                padding:       "8px 18px",
                borderRadius:  8,
                fontSize:      "0.8rem",
                fontWeight:    700,
                background:    T.card,
                border:        `1px solid ${T.border}`,
                color:         T.text,
                cursor:        "pointer",
                letterSpacing: "0.04em",
                transition:    "border-color 0.15s, background 0.15s",
                outline:       "none",
              }}
              onMouseEnter={(e) => { e.currentTarget.style.borderColor = T.accent; e.currentTarget.style.background = T.accent + "15"; }}
              onMouseLeave={(e) => { e.currentTarget.style.borderColor = T.border; e.currentTarget.style.background = T.card; }}
            >
              {btn.label}
            </button>
          ))}
        </div>

      </div>
    </div>
  );
}

export const headers = (headersArgs) => boundary.headers(headersArgs);
