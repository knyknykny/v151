import { useLoaderData, useNavigate } from "react-router";
import { boundary } from "@shopify/shopify-app-react-router/server";
import { authenticate } from "../shopify.server";

// ─── Loader ──────────────────────────────────────────────────────────────────
export const loader = async ({ request }) => {
  const { admin } = await authenticate.admin(request);

  // 1. Get all pre-order products with their release dates
  const productsRes = await admin.graphql(`#graphql
    query preorderProducts {
      shop { myshopifyDomain }
      products(first: 50, query: "tag:pre-order") {
        edges {
          node {
            id title productType
            featuredImage { url }
            releaseDate: metafield(namespace: "custom", key: "release_date") { value }
            priceRangeV2 { minVariantPrice { amount currencyCode } }
          }
        }
      }
    }
  `);

  const productsData = await productsRes.json();
  const shopHandle   = productsData.data?.shop?.myshopifyDomain?.replace(".myshopify.com", "") ?? "";
  const preorderProducts = productsData.data?.products?.edges?.map((e) => e.node) ?? [];
  const preorderIds      = new Set(preorderProducts.map((p) => p.id));

  // Map product id -> product info for quick lookup
  const productMap = {};
  preorderProducts.forEach((p) => { productMap[p.id] = p; });

  // 2. Get unfulfilled paid orders
  const ordersRes = await admin.graphql(`#graphql
    query preorderOrders {
      orders(
        first: 100
        sortKey: CREATED_AT
        reverse: true
        query: "financial_status:paid fulfillment_status:unfulfilled"
      ) {
        edges {
          node {
            id name createdAt
            totalPriceSet { shopMoney { amount currencyCode } }
            customer { firstName lastName email }
            shippingAddress { city countryCodeV2 }
            lineItems(first: 10) {
              edges {
                node {
                  title quantity
                  product { id }
                }
              }
            }
          }
        }
      }
    }
  `);

  const ordersData = await ordersRes.json();
  const allOrders  = ordersData.data?.orders?.edges?.map((e) => e.node) ?? [];

  // Filter to orders that contain at least one pre-order product
  const preorderOrders = allOrders.filter((order) =>
    order.lineItems.edges.some((e) => preorderIds.has(e.node.product?.id))
  );

  // 3. Group orders by pre-order product
  const groups = {}; // productId -> { product, orders[] }

  preorderOrders.forEach((order) => {
    order.lineItems.edges.forEach(({ node: item }) => {
      const pid = item.product?.id;
      if (!pid || !preorderIds.has(pid)) return;
      if (!groups[pid]) {
        groups[pid] = { product: productMap[pid], orders: [], orderIds: new Set() };
      }
      if (!groups[pid].orderIds.has(order.id)) {
        groups[pid].orders.push(order);
        groups[pid].orderIds.add(order.id);
      }
    });
  });

  // Convert to sorted array (soonest release date first)
  const groupList = Object.values(groups)
    .map(({ product, orders }) => ({ product, orders }))
    .sort((a, b) => {
      const da = a.product?.releaseDate?.value ?? "9999";
      const db = b.product?.releaseDate?.value ?? "9999";
      return da.localeCompare(db);
    });

  // Products on pre-order with no orders yet
  const productIdsWithOrders = new Set(Object.keys(groups));
  const emptyPreorders = preorderProducts.filter((p) => !productIdsWithOrders.has(p.id));

  return {
    shopHandle,
    groups:         groupList,
    emptyPreorders,
    totalOrders:    preorderOrders.length,
    totalProducts:  preorderProducts.length,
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
  green:     "#10b981",
  amber:     "#f59e0b",
  purple:    "#a855f7",
  teal:      "#06b6d4",
};

function fmt(amount, currency) {
  return new Intl.NumberFormat("en-GB", {
    style: "currency", currency: currency || "GBP",
  }).format(Number(amount));
}

function fmtDate(iso) {
  if (!iso) return "—";
  return new Date(iso).toLocaleDateString("en-GB", {
    day: "numeric", month: "short", year: "numeric",
  });
}

function fmtRelease(dateStr) {
  if (!dateStr) return null;
  // dateStr is YYYY-MM-DD
  const d = new Date(dateStr + "T00:00:00");
  return d.toLocaleDateString("en-GB", { day: "numeric", month: "long", year: "numeric" });
}

function daysUntil(dateStr) {
  if (!dateStr) return null;
  const release = new Date(dateStr + "T00:00:00");
  const today   = new Date();
  today.setHours(0, 0, 0, 0);
  const diff = Math.round((release - today) / 86400000);
  if (diff < 0)  return "Released";
  if (diff === 0) return "Today!";
  if (diff === 1) return "Tomorrow";
  return diff + " days";
}

// ─── Component ────────────────────────────────────────────────────────────────
export default function Preorders() {
  const { shopHandle, groups, emptyPreorders, totalOrders, totalProducts } = useLoaderData();
  const navigate = useNavigate();

  const numId = (gid) => gid.split("/").pop();

  return (
    <div style={{ background: T.bg, flex: 1 }}>
      {/* Page header */}
      <div style={{
        display: "flex", alignItems: "center", justifyContent: "space-between",
        padding: "20px 32px", borderBottom: `1px solid ${T.border}`,
      }}>
        <div>
          <h1 style={{ margin: 0, color: "#EDE0C8", fontSize: "1.6rem", fontWeight: 800, letterSpacing: "0.1em", textTransform: "uppercase" }}>
            Pre-Orders
          </h1>
          <p style={{ margin: "3px 0 0", color: T.textFaint, fontSize: "0.8rem" }}>
            Track and fulfil upcoming drop orders
          </p>
        </div>
        <button onClick={() => navigate("/app/add-product")}
          style={{
            padding: "9px 20px", background: T.accent, border: "none",
            borderRadius: 9, color: "#fff", fontWeight: 700, fontSize: "0.86rem",
            cursor: "pointer", boxShadow: ("0 2px 12px " + T.accent + "44"), outline: "none",
          }}>
          + Add Pre-order
        </button>
      </div>

      <div style={{ padding: "24px 32px", display: "flex", flexDirection: "column", gap: 20 }}>

        {/* Stats */}
        <div style={{ display: "grid", gridTemplateColumns: "repeat(3, 1fr)", gap: 12 }}>
          {[
            { label: "Products on Pre-order", value: totalProducts, colour: T.purple },
            { label: "Pending Orders",         value: totalOrders,   colour: T.amber  },
            { label: "Groups",                 value: groups.length, colour: T.teal   },
          ].map(({ label, value, colour }) => (
            <div key={label} style={{
              background: T.card, border: `1px solid ${T.border}`,
              borderLeft: ("3px solid " + colour),
              borderRadius: 12, padding: "16px 20px",
            }}>
              <div style={{ fontSize: "2rem", fontWeight: 800, color: colour, lineHeight: 1, marginBottom: 4 }}>
                {value}
              </div>
              <div style={{ fontSize: "0.7rem", color: T.muted, textTransform: "uppercase", letterSpacing: "0.1em" }}>
                {label}
              </div>
            </div>
          ))}
        </div>

        {/* Empty state */}
        {totalProducts === 0 && (
          <div style={{
            background: T.card, border: `1px solid ${T.border}`,
            borderRadius: 12, padding: "60px 32px", textAlign: "center",
          }}>
            <div style={{ fontSize: "3rem", marginBottom: 12 }}>📦</div>
            <div style={{ color: T.text, fontWeight: 700, fontSize: "1rem", marginBottom: 6 }}>
              No pre-order products yet
            </div>
            <div style={{ color: T.muted, fontSize: "0.86rem", marginBottom: 20 }}>
              Add a Sealed product and enable pre-order to get started
            </div>
            <button onClick={() => navigate("/app/add-product")}
              style={{
                padding: "10px 24px", background: T.accent, border: "none",
                borderRadius: 8, color: "#fff", fontWeight: 700, cursor: "pointer",
              }}>
              Add Pre-order Product
            </button>
          </div>
        )}

        {/* Pre-order products with no orders yet */}
        {emptyPreorders.length > 0 && (
          <div style={{
            background: T.card, border: `1px solid ${T.border}`,
            borderRadius: 12, overflow: "hidden",
          }}>
            <div style={{
              padding: "14px 20px", borderBottom: `1px solid ${T.border}`,
              display: "flex", justifyContent: "space-between", alignItems: "center",
            }}>
              <span style={{ fontWeight: 700, fontSize: "0.85rem", color: T.text, textTransform: "uppercase", letterSpacing: "0.06em" }}>
                Awaiting Orders
              </span>
              <span style={{ fontSize: "0.75rem", color: T.muted }}>
                {emptyPreorders.length} product{emptyPreorders.length !== 1 ? "s" : ""} live, no orders yet
              </span>
            </div>
            <div>
              {emptyPreorders.map((p, i) => {
                const release = p.releaseDate?.value;
                return (
                  <div key={p.id} style={{
                    display: "flex", alignItems: "center", gap: 14,
                    padding: "12px 20px",
                    borderBottom: i < emptyPreorders.length - 1 ? `1px solid ${T.border}` : "none",
                  }}>
                    <div style={{ width: 40, height: 40, borderRadius: 8, overflow: "hidden", background: T.surface, flexShrink: 0, display: "flex", alignItems: "center", justifyContent: "center" }}>
                      {p.featuredImage
                        ? <img src={p.featuredImage.url} alt="" style={{ width: "100%", height: "100%", objectFit: "cover" }} />
                        : <span style={{ fontSize: "1.2rem" }}>📦</span>
                      }
                    </div>
                    <div style={{ flex: 1 }}>
                      <div style={{ fontWeight: 600, color: T.text, fontSize: "0.88rem" }}>{p.title}</div>
                      {release && (
                        <div style={{ fontSize: "0.75rem", color: T.purple, marginTop: 2 }}>
                          Releases {fmtRelease(release)}
                        </div>
                      )}
                    </div>
                    {release && (
                      <div style={{
                        padding: "4px 12px", borderRadius: 20,
                        background: "rgba(168,85,247,0.12)", color: T.purple,
                        border: "1px solid rgba(168,85,247,0.35)",
                        fontSize: "0.76rem", fontWeight: 700, whiteSpace: "nowrap",
                      }}>
                        {daysUntil(release)}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          </div>
        )}

        {/* Grouped pre-order orders */}
        {groups.map(({ product, orders }) => {
          const release    = product?.releaseDate?.value;
          const countdown  = daysUntil(release);
          const urgent     = countdown && !isNaN(parseInt(countdown)) && parseInt(countdown) <= 7;
          const totalRev   = orders.reduce((sum, o) => sum + Number(o.totalPriceSet.shopMoney.amount), 0);
          const currency   = orders[0]?.totalPriceSet.shopMoney.currencyCode ?? "GBP";
          const productUrl = "https://admin.shopify.com/store/" + shopHandle + "/products/" + numId(product.id);

          return (
            <div key={product.id} style={{
              background: T.card, border: `1px solid ${T.border}`,
              borderRadius: 12, overflow: "hidden",
            }}>
              {/* Product header */}
              <div style={{
                display: "flex", alignItems: "center", gap: 14,
                padding: "16px 20px", borderBottom: `1px solid ${T.border}`,
                background: "rgba(168,85,247,0.05)",
              }}>
                <div style={{ width: 48, height: 48, borderRadius: 10, overflow: "hidden", background: T.surface, flexShrink: 0, display: "flex", alignItems: "center", justifyContent: "center" }}>
                  {product?.featuredImage
                    ? <img src={product.featuredImage.url} alt="" style={{ width: "100%", height: "100%", objectFit: "cover" }} />
                    : <span style={{ fontSize: "1.4rem" }}>📦</span>
                  }
                </div>

                <div style={{ flex: 1 }}>
                  <div style={{ fontWeight: 700, color: T.text, fontSize: "0.95rem" }}>
                    {product?.title ?? "Unknown Product"}
                  </div>
                  <div style={{ display: "flex", gap: 8, marginTop: 4, flexWrap: "wrap", alignItems: "center" }}>
                    {release && (
                      <span style={{ fontSize: "0.78rem", color: T.purple, fontWeight: 600 }}>
                        Releases {fmtRelease(release)}
                      </span>
                    )}
                    {countdown && (
                      <span style={{
                        padding: "2px 10px", borderRadius: 20, fontSize: "0.72rem", fontWeight: 700,
                        background: urgent ? (T.amber + "22") : "rgba(168,85,247,0.12)",
                        color:      urgent ? T.amber            : T.purple,
                        border:     "1px solid " + (urgent ? (T.amber + "44") : "rgba(168,85,247,0.35)"),
                      }}>
                        {countdown}
                      </span>
                    )}
                  </div>
                </div>

                <div style={{ textAlign: "right", flexShrink: 0 }}>
                  <div style={{ fontSize: "1.4rem", fontWeight: 800, color: T.green }}>
                    {fmt(totalRev, currency)}
                  </div>
                  <div style={{ fontSize: "0.72rem", color: T.muted, marginTop: 2 }}>
                    {orders.length} order{orders.length !== 1 ? "s" : ""}
                  </div>
                  <a href={productUrl} target="_top"
                    style={{ fontSize: "0.72rem", color: T.accent, textDecoration: "none", marginTop: 4, display: "inline-block" }}>
                    Edit product
                  </a>
                </div>
              </div>

              {/* Orders table header */}
              <div style={{
                display: "grid",
                gridTemplateColumns: "100px 1fr 180px 90px 110px 130px",
                gap: 12, padding: "8px 20px",
                borderBottom: `1px solid ${T.border}`,
              }}>
                {["Order", "Customer", "Items", "Total", "Date", "Action"].map((h) => (
                  <div key={h} style={{ fontSize: "0.68rem", fontWeight: 700, textTransform: "uppercase", letterSpacing: "0.12em", color: T.muted }}>
                    {h}
                  </div>
                ))}
              </div>

              {/* Order rows */}
              {orders.map((order, i) => {
                const customer  = order.customer
                  ? ((order.customer.firstName ?? "") + " " + (order.customer.lastName ?? "")).trim()
                  : "Guest";
                const email     = order.customer?.email ?? "";
                const city      = order.shippingAddress?.city ?? "";
                const country   = order.shippingAddress?.countryCodeV2 ?? "";
                const total     = fmt(Number(order.totalPriceSet.shopMoney.amount), order.totalPriceSet.shopMoney.currencyCode);
                const orderId   = numId(order.id);
                const adminUrl  = "https://admin.shopify.com/store/" + shopHandle + "/orders/" + orderId;
                const items     = order.lineItems.edges.map((e) => e.node.title + (e.node.quantity > 1 ? (" x" + e.node.quantity) : "")).join(", ");

                return (
                  <div key={order.id}
                    style={{
                      display: "grid",
                      gridTemplateColumns: "100px 1fr 180px 90px 110px 130px",
                      gap: 12, padding: "12px 20px", alignItems: "center",
                      borderBottom: i < orders.length - 1 ? `1px solid ${T.border}` : "none",
                      transition: "background 0.15s",
                    }}
                    onMouseEnter={(e) => (e.currentTarget.style.background = T.surface3)}
                    onMouseLeave={(e) => (e.currentTarget.style.background = "transparent")}
                  >
                    {/* Order # */}
                    <div style={{ fontWeight: 700, color: T.text, fontSize: "0.86rem" }}>
                      {order.name}
                    </div>

                    {/* Customer */}
                    <div>
                      <div style={{ fontWeight: 600, color: T.text, fontSize: "0.84rem" }}>{customer}</div>
                      <div style={{ fontSize: "0.72rem", color: T.muted, marginTop: 1 }}>
                        {email}{city ? (" · " + city + (country ? ", " + country : "")) : ""}
                      </div>
                    </div>

                    {/* Items */}
                    <div style={{ fontSize: "0.78rem", color: T.textFaint, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                      {items}
                    </div>

                    {/* Total */}
                    <div style={{ fontWeight: 700, color: T.text, fontSize: "0.88rem" }}>
                      {total}
                    </div>

                    {/* Date */}
                    <div style={{ fontSize: "0.78rem", color: T.muted }}>
                      {fmtDate(order.createdAt)}
                    </div>

                    {/* Fulfil button */}
                    <div>
                      <a href={adminUrl} target="_top"
                        style={{
                          display: "inline-block", padding: "6px 14px",
                          background: T.accent, borderRadius: 7,
                          color: "#fff", fontSize: "0.76rem", fontWeight: 700,
                          textDecoration: "none", letterSpacing: "0.04em",
                          whiteSpace: "nowrap",
                        }}>
                        Fulfil + Label
                      </a>
                    </div>
                  </div>
                );
              })}
            </div>
          );
        })}

      </div>
    </div>
  );
}

export const headers = (headersArgs) => boundary.headers(headersArgs);
