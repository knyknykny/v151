import { useState } from "react";
import { useLoaderData, useNavigate, useFetcher } from "react-router";
import { useAppBridge } from "@shopify/app-bridge-react";
import { boundary } from "@shopify/shopify-app-react-router/server";
import { authenticate } from "../shopify.server";

// ─── Server loader ────────────────────────────────────────────────────────────
export const loader = async ({ request }) => {
  const { admin } = await authenticate.admin(request);

  const url    = new URL(request.url);
  const cursor = url.searchParams.get("cursor") || null;
  const filter = url.searchParams.get("type")   || "all";
  const query  = filter !== "all" ? "product_type:" + filter : "";

  const [productsRes, locationRes] = await Promise.all([
    admin.graphql(`#graphql
      query inventoryProducts($first: Int!, $after: String, $query: String) {
        products(first: $first, after: $after, query: $query, sortKey: CREATED_AT, reverse: true) {
          pageInfo { hasNextPage endCursor }
          edges {
            node {
              id title status productType totalInventory
              priceRangeV2 { minVariantPrice { amount currencyCode } }
              featuredImage { url altText }
              createdAt
            }
          }
        }
      }
    `, { variables: { first: 20, after: cursor, query } }),
    admin.graphql(`#graphql
      query { locations(first: 1) { edges { node { id name } } } }
    `),
  ]);

  const data       = await productsRes.json();
  const locData    = await locationRes.json();
  const conn       = data.data?.products;
  const locationId = locData.data?.locations?.edges?.[0]?.node?.id || null;

  return {
    products:   conn?.edges?.map((e) => e.node) ?? [],
    pageInfo:   conn?.pageInfo ?? {},
    filter,
    locationId,
  };
};

// ─── Action (bulk operations) ─────────────────────────────────────────────────
export const action = async ({ request }) => {
  const { admin } = await authenticate.admin(request);
  const formData   = await request.formData();
  const intent     = formData.get("intent");
  const ids        = JSON.parse(formData.get("ids") || "[]");
  const locationId = formData.get("locationId");

  // ── Bulk delete ─────────────────────────────────────────────
  if (intent === "bulk-delete") {
    for (const id of ids) {
      await admin.graphql(`#graphql
        mutation productDelete($input: ProductDeleteInput!) {
          productDelete(input: $input) { deletedProductId userErrors { message } }
        }
      `, { variables: { input: { id } } });
    }
    return { success: true, intent };
  }

  // ── Bulk set in stock (activate inventory + qty 1) ──────────
  if (intent === "bulk-set-in-stock") {
    if (!locationId) return { error: "No location found" };
    for (const productId of ids) {
      // 1. Get inventory item ID
      const varRes  = await admin.graphql(`#graphql
        query getVariant($id: ID!) {
          product(id: $id) {
            variants(first: 1) { edges { node { inventoryItem { id } } } }
          }
        }
      `, { variables: { id: productId } });
      const varData = await varRes.json();
      const inventoryItemId = varData.data?.product?.variants?.edges?.[0]?.node?.inventoryItem?.id;
      if (!inventoryItemId) continue;

      // 2. Enable tracking
      await admin.graphql(`#graphql
        mutation enableTracking($id: ID!, $input: InventoryItemInput!) {
          inventoryItemUpdate(id: $id, input: $input) { userErrors { message } }
        }
      `, { variables: { id: inventoryItemId, input: { tracked: true } } });

      // 3. Activate at location
      await admin.graphql(`#graphql
        mutation activate($inventoryItemId: ID!, $locationId: ID!) {
          inventoryActivate(inventoryItemId: $inventoryItemId, locationId: $locationId) {
            userErrors { message }
          }
        }
      `, { variables: { inventoryItemId, locationId } });

      // 4. Set quantity to 1
      await admin.graphql(`#graphql
        mutation setQty($input: InventorySetOnHandQuantitiesInput!) {
          inventorySetOnHandQuantities(input: $input) { userErrors { message } }
        }
      `, {
        variables: {
          input: {
            reason: "correction",
            setQuantities: [{ inventoryItemId, locationId, quantity: 1 }],
          },
        },
      });
    }
    return { success: true, intent };
  }

  // ── Toggle publish status ────────────────────────────────────
  if (intent === "bulk-toggle-status") {
    const status = formData.get("status"); // "ACTIVE" or "DRAFT"
    for (const id of ids) {
      await admin.graphql(`#graphql
        mutation productUpdate($input: ProductInput!) {
          productUpdate(input: $input) { product { id } userErrors { message } }
        }
      `, { variables: { input: { id, status } } });
    }
    return { success: true, intent };
  }

  return { error: "Unknown intent" };
};

// ─── Design tokens ────────────────────────────────────────────────────────────
const T = {
  bg:          "#0a0a0a",
  surface:     "#111111",
  surface2:    "#161616",
  surface3:    "#1e1e1e",
  border:      "rgba(237,224,200,0.08)",
  borderSolid: "#2a2a2a",
  accent:      "#C42B2B",
  text:        "#EDE0C8",
  textFaint:   "rgba(237,224,200,0.65)",
  textMuted:   "rgba(237,224,200,0.38)",
  green:       "#10b981",
  amber:       "#f59e0b",
  blue:        "#60a5fa",
  teal:        "#06b6d4",
};

// ─── Helpers ──────────────────────────────────────────────────────────────────
function formatPrice(product) {
  const p = product.priceRangeV2?.minVariantPrice;
  if (!p) return "—";
  return new Intl.NumberFormat("en-GB", {
    style: "currency",
    currency: p.currencyCode || "GBP",
  }).format(Number(p.amount));
}

function typeColour(type) {
  if (!type) return T.textMuted;
  const t = type.toLowerCase();
  if (t === "singles") return T.blue;
  if (t === "graded")  return T.amber;
  if (t === "sealed")  return T.green;
  return T.textMuted;
}

const FILTERS = ["all", "Singles", "Graded", "Sealed"];

// ─── Checkbox ─────────────────────────────────────────────────────────────────
function Checkbox({ checked, indeterminate = false, onChange, onClick }) {
  return (
    <div
      onClick={(e) => { e.stopPropagation(); onClick?.(e); onChange?.(!checked); }}
      style={{
        width: 18, height: 18, borderRadius: 4, flexShrink: 0,
        border: "2px solid " + (checked || indeterminate ? T.accent : "rgba(237,224,200,0.25)"),
        background: checked || indeterminate ? T.accent : "transparent",
        display: "flex", alignItems: "center", justifyContent: "center",
        cursor: "pointer", transition: "all 0.15s",
      }}
    >
      {checked && (
        <svg width="10" height="8" viewBox="0 0 10 8" fill="none">
          <path d="M1 4l2.5 2.5L9 1" stroke="#fff" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"/>
        </svg>
      )}
      {!checked && indeterminate && (
        <div style={{ width: 8, height: 2, background: "#fff", borderRadius: 1 }} />
      )}
    </div>
  );
}

// ─── Product table ────────────────────────────────────────────────────────────
function ProductTable({ rows, onEdit, dimmed = false, selected, onToggle, onToggleAll }) {
  const cols = "32px 44px 1fr 100px 80px 90px 68px 56px";
  const allChecked  = rows.length > 0 && rows.every((r) => selected.has(r.id));
  const someChecked = !allChecked && rows.some((r) => selected.has(r.id));

  return (
    <div style={{
      background:   T.surface2,
      border:       "1px solid " + T.border,
      borderRadius: "14px",
      overflow:     "hidden",
      opacity:      dimmed ? 0.7 : 1,
    }}>
      {/* Header */}
      <div style={{
        display: "grid", gridTemplateColumns: cols,
        gap: "10px", padding: "10px 16px",
        borderBottom: "1px solid " + T.border,
        alignItems: "center",
      }}>
        <Checkbox
          checked={allChecked}
          indeterminate={someChecked}
          onChange={() => onToggleAll(rows.map((r) => r.id), !allChecked)}
        />
        {["", "Title", "Category", "Price", "Stock", "Status", ""].map((h, i) => (
          <div key={i} style={{
            fontSize: "0.66rem", fontWeight: 700,
            textTransform: "uppercase", letterSpacing: "0.12em", color: T.textMuted,
          }}>{h}</div>
        ))}
      </div>

      {/* Rows */}
      {rows.map((p, i) => (
        <div
          key={p.id}
          style={{
            display: "grid", gridTemplateColumns: cols,
            alignItems: "center", gap: "10px", padding: "10px 16px",
            borderBottom: i < rows.length - 1 ? "1px solid " + T.border : "none",
            background: selected.has(p.id) ? "rgba(196,43,43,0.06)" : "transparent",
            transition: "background 0.12s",
          }}
          onMouseEnter={(e) => { if (!selected.has(p.id)) e.currentTarget.style.background = T.surface3; }}
          onMouseLeave={(e) => { e.currentTarget.style.background = selected.has(p.id) ? "rgba(196,43,43,0.06)" : "transparent"; }}
        >
          {/* Checkbox */}
          <Checkbox
            checked={selected.has(p.id)}
            onChange={() => onToggle(p.id)}
          />

          {/* Image */}
          <div style={{
            width: 40, height: 40, borderRadius: "7px", overflow: "hidden",
            background: T.surface, border: "1px solid " + T.border,
            flexShrink: 0, display: "flex", alignItems: "center", justifyContent: "center",
          }}>
            {p.featuredImage
              ? <img src={p.featuredImage.url} alt="" style={{ width: "100%", height: "100%", objectFit: "cover" }} />
              : <span style={{ fontSize: "1.1rem" }}>🃏</span>
            }
          </div>

          {/* Title */}
          <div style={{ fontWeight: 600, color: T.text, fontSize: "0.84rem", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
            {p.title}
          </div>

          {/* Category */}
          <div>
            <span style={{
              display: "inline-block", padding: "2px 9px", borderRadius: "20px",
              fontSize: "0.65rem", fontWeight: 700, textTransform: "uppercase", letterSpacing: "0.08em",
              background: typeColour(p.productType) + "22",
              color: typeColour(p.productType),
              border: "1px solid " + typeColour(p.productType) + "44",
            }}>
              {p.productType || "—"}
            </span>
          </div>

          {/* Price */}
          <div style={{ fontWeight: 700, color: T.text, fontSize: "0.86rem" }}>
            {formatPrice(p)}
          </div>

          {/* Stock */}
          <div style={{ fontWeight: 600, fontSize: "0.8rem", color: p.totalInventory > 0 ? T.green : T.accent }}>
            {p.totalInventory > 0 ? p.totalInventory + " in stock" : "Out of stock"}
          </div>

          {/* Status */}
          <div style={{ fontSize: "0.74rem", fontWeight: 700 }}>
            <span style={{ color: p.status === "ACTIVE" ? T.green : T.amber, display: "flex", alignItems: "center", gap: "4px" }}>
              <span style={{
                width: 6, height: 6, borderRadius: "50%",
                background: p.status === "ACTIVE" ? T.green : T.amber,
                display: "inline-block", flexShrink: 0,
              }} />
              {p.status === "ACTIVE" ? "Live" : "Draft"}
            </span>
          </div>

          {/* Edit button */}
          <button
            onClick={(e) => { e.stopPropagation(); onEdit(p.id); }}
            title="Edit in Shopify"
            style={{
              padding: "5px 10px", border: "1px solid " + T.border,
              borderRadius: "7px", background: T.surface3,
              color: T.textFaint, fontSize: "0.72rem", fontWeight: 700,
              cursor: "pointer", letterSpacing: "0.04em", transition: "all 0.15s",
              whiteSpace: "nowrap",
            }}
            onMouseEnter={(e) => { e.currentTarget.style.borderColor = T.accent; e.currentTarget.style.color = T.accent; }}
            onMouseLeave={(e) => { e.currentTarget.style.borderColor = T.border; e.currentTarget.style.color = T.textFaint; }}
          >
            Edit
          </button>
        </div>
      ))}
    </div>
  );
}

// ─── Bulk action bar ──────────────────────────────────────────────────────────
function BulkBar({ count, onDelete, onSetInStock, onSetLive, onSetDraft, onClear, loading }) {
  const btnBase = {
    padding: "7px 14px", borderRadius: "8px", fontSize: "0.76rem",
    fontWeight: 700, cursor: loading ? "wait" : "pointer",
    border: "1px solid " + T.border, letterSpacing: "0.04em",
    transition: "all 0.15s", outline: "none",
    opacity: loading ? 0.6 : 1,
  };
  return (
    <div style={{
      position: "sticky", top: 52, zIndex: 100,
      display: "flex", alignItems: "center", gap: "10px",
      background: "#1a1212", border: "1px solid rgba(196,43,43,0.3)",
      borderRadius: "12px", padding: "10px 16px", marginBottom: "16px",
      boxShadow: "0 4px 24px rgba(196,43,43,0.15)",
    }}>
      <span style={{ fontSize: "0.8rem", fontWeight: 700, color: T.accent, marginRight: 4 }}>
        {count} selected
      </span>
      <div style={{ flex: 1 }} />
      <button
        style={{ ...btnBase, background: "rgba(16,185,129,0.12)", color: T.green, borderColor: "rgba(16,185,129,0.3)" }}
        onClick={onSetInStock}
      >
        ✓ Set In Stock
      </button>
      <button
        style={{ ...btnBase, background: "rgba(96,165,250,0.12)", color: T.blue, borderColor: "rgba(96,165,250,0.3)" }}
        onClick={onSetLive}
      >
        ↑ Set Live
      </button>
      <button
        style={{ ...btnBase, background: "rgba(245,158,11,0.12)", color: T.amber, borderColor: "rgba(245,158,11,0.3)" }}
        onClick={onSetDraft}
      >
        ↓ Set Draft
      </button>
      <button
        style={{ ...btnBase, background: "rgba(196,43,43,0.12)", color: T.accent, borderColor: "rgba(196,43,43,0.3)" }}
        onClick={onDelete}
      >
        🗑 Delete
      </button>
      <button
        style={{ ...btnBase, background: "transparent", color: T.textMuted, borderColor: T.border }}
        onClick={onClear}
      >
        ✕ Clear
      </button>
    </div>
  );
}

// ─── Section header ───────────────────────────────────────────────────────────
function SectionHeader({ label, count, colour }) {
  return (
    <div style={{ display: "flex", alignItems: "center", gap: 10, marginBottom: 10 }}>
      <span style={{ fontSize: "0.7rem", fontWeight: 800, textTransform: "uppercase", letterSpacing: "0.12em", color: colour }}>
        {label}
      </span>
      <span style={{
        background: colour + "22", color: colour,
        border: "1px solid " + colour + "44",
        fontSize: "0.65rem", fontWeight: 700, padding: "1px 8px", borderRadius: 20,
      }}>
        {count}
      </span>
    </div>
  );
}

// ─── Main component ───────────────────────────────────────────────────────────
export default function Inventory() {
  const { products, pageInfo, filter, locationId } = useLoaderData();
  const shopify      = useAppBridge();
  const navigate     = useNavigate();
  const bulkFetcher  = useFetcher();

  const [search,   setSearch]   = useState("");
  const [selected, setSelected] = useState(new Set());

  const loading = bulkFetcher.state !== "idle";

  const filtered   = products.filter((p) => p.title.toLowerCase().includes(search.toLowerCase()));
  const inStock    = filtered.filter((p) => p.totalInventory > 0);
  const outOfStock = filtered.filter((p) => p.totalInventory === 0);

  // ── Selection helpers ──────────────────────────────────────────────────────
  function toggleSelect(id) {
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id); else next.add(id);
      return next;
    });
  }

  function toggleAll(ids, add) {
    setSelected((prev) => {
      const next = new Set(prev);
      ids.forEach((id) => (add ? next.add(id) : next.delete(id)));
      return next;
    });
  }

  // ── Actions ────────────────────────────────────────────────────────────────
  function openEdit(id) {
    shopify.intents?.invoke?.("edit:shopify/Product", { value: id });
  }

  function switchFilter(f) {
    const params = new URLSearchParams();
    if (f !== "all") params.set("type", f);
    navigate("/app/inventory?" + params.toString());
    setSelected(new Set());
  }

  function bulkSubmit(intent, extra = {}) {
    const fd = new FormData();
    fd.append("intent",     intent);
    fd.append("ids",        JSON.stringify([...selected]));
    fd.append("locationId", locationId || "");
    Object.entries(extra).forEach(([k, v]) => fd.append(k, v));
    bulkFetcher.submit(fd, { method: "POST" });
    setSelected(new Set());
  }

  function handleBulkDelete() {
    if (!window.confirm("Permanently delete " + selected.size + " product(s)? This cannot be undone.")) return;
    bulkSubmit("bulk-delete");
  }

  // Stats
  const live    = products.filter((p) => p.status === "ACTIVE").length;
  const draft   = products.filter((p) => p.status !== "ACTIVE").length;
  const noStock = products.filter((p) => p.totalInventory === 0).length;

  return (
    <div style={{ background: T.bg, flex: 1 }}>

      {/* ── Page header ─────────────────────────────────────────── */}
      <div style={{
        display: "flex", alignItems: "center", justifyContent: "space-between",
        padding: "20px 32px", borderBottom: "1px solid rgba(255,255,255,0.07)",
      }}>
        <div>
          <h1 style={{ margin: 0, color: T.text, fontSize: "1.6rem", fontWeight: 800, letterSpacing: "0.1em", textTransform: "uppercase" }}>
            Inventory
          </h1>
          <p style={{ margin: "3px 0 0", color: T.textFaint, fontSize: "0.8rem" }}>
            {products.length} product{products.length !== 1 ? "s" : ""} loaded
          </p>
        </div>
        <button
          onClick={() => navigate("/app/add-product")}
          style={{
            padding: "9px 20px", background: T.accent, border: "none",
            borderRadius: 9, color: "#fff", fontWeight: 700, fontSize: "0.86rem",
            cursor: "pointer", letterSpacing: "0.04em",
            boxShadow: "0 2px 12px rgba(196,43,43,0.27)", outline: "none",
          }}
        >
          + Add Product
        </button>
      </div>

      {/* ── Content ─────────────────────────────────────────────── */}
      <div style={{ padding: "24px 32px" }}>

        {/* Stats row */}
        <div style={{ display: "grid", gridTemplateColumns: "repeat(4, 1fr)", gap: "12px", marginBottom: "24px" }}>
          {[
            { label: "Showing",  value: products.length, colour: T.textFaint },
            { label: "Live",     value: live,             colour: T.green },
            { label: "Draft",    value: draft,            colour: T.amber },
            { label: "No stock", value: noStock,          colour: T.accent },
          ].map(({ label, value, colour }) => (
            <div key={label} style={{
              background: T.surface2, border: "1px solid rgba(255,255,255,0.07)",
              borderLeft: "3px solid " + colour, borderRadius: "10px", padding: "14px 16px",
            }}>
              <div style={{ fontSize: "1.4rem", fontWeight: 800, color: colour }}>{value}</div>
              <div style={{ fontSize: "0.72rem", fontWeight: 700, textTransform: "uppercase", letterSpacing: "0.1em", color: T.textMuted, marginTop: "2px" }}>{label}</div>
            </div>
          ))}
        </div>

        {/* Toolbar */}
        <div style={{ display: "flex", gap: "12px", alignItems: "center", marginBottom: "16px", flexWrap: "wrap" }}>
          <div style={{ display: "flex", gap: "6px" }}>
            {FILTERS.map((f) => (
              <button key={f} type="button" onClick={() => switchFilter(f)} style={{
                padding: "7px 16px",
                border: "1px solid " + (filter === f ? T.accent : "rgba(255,255,255,0.07)"),
                borderRadius: "20px",
                background: filter === f ? T.accent + "22" : T.surface2,
                color: filter === f ? T.accent : T.textFaint,
                fontWeight: 700, fontSize: "0.76rem", textTransform: "uppercase",
                letterSpacing: "0.08em", cursor: "pointer", transition: "all 0.15s", outline: "none",
              }}>
                {f === "all" ? "All Types" : f}
              </button>
            ))}
          </div>

          <div style={{ marginLeft: "auto", position: "relative" }}>
            <span style={{ position: "absolute", left: "12px", top: "50%", transform: "translateY(-50%)", color: T.textMuted, fontSize: "0.88rem" }}>🔍</span>
            <input
              type="search"
              placeholder="Search products..."
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              style={{
                background: T.surface2, border: "1px solid rgba(255,255,255,0.07)",
                borderRadius: "10px", padding: "9px 14px 9px 36px",
                color: T.text, fontSize: "0.86rem", outline: "none", width: "240px", fontFamily: "inherit",
              }}
            />
          </div>
        </div>

        {/* Bulk action bar */}
        {selected.size > 0 && (
          <BulkBar
            count={selected.size}
            loading={loading}
            onSetInStock={() => bulkSubmit("bulk-set-in-stock")}
            onSetLive={() => bulkSubmit("bulk-toggle-status", { status: "ACTIVE" })}
            onSetDraft={() => bulkSubmit("bulk-toggle-status", { status: "DRAFT" })}
            onDelete={handleBulkDelete}
            onClear={() => setSelected(new Set())}
          />
        )}

        {/* Action feedback */}
        {bulkFetcher.data?.success && (
          <div style={{
            marginBottom: 16, padding: "10px 16px", borderRadius: 10,
            background: "rgba(16,185,129,0.1)", border: "1px solid rgba(16,185,129,0.3)",
            color: T.green, fontSize: "0.82rem", fontWeight: 600,
          }}>
            ✓ Done — refresh the page to see updated counts.
          </div>
        )}
        {bulkFetcher.data?.error && (
          <div style={{
            marginBottom: 16, padding: "10px 16px", borderRadius: 10,
            background: "rgba(196,43,43,0.1)", border: "1px solid rgba(196,43,43,0.3)",
            color: T.accent, fontSize: "0.82rem", fontWeight: 600,
          }}>
            ✗ {bulkFetcher.data.error}
          </div>
        )}

        {/* Table renderer */}
        {filtered.length === 0 ? (
          <div style={{
            background: T.surface2, border: "1px solid " + T.border,
            borderRadius: "14px", padding: "60px 0", textAlign: "center", color: T.textMuted,
          }}>
            {search ? "No products matching \"" + search + "\"" : "No products found."}
          </div>
        ) : (
          <div style={{ display: "flex", flexDirection: "column", gap: 24 }}>

            {/* In Stock */}
            {inStock.length > 0 && (
              <div>
                <SectionHeader label="In Stock" count={inStock.length} colour={T.green} />
                <ProductTable
                  rows={inStock}
                  onEdit={openEdit}
                  selected={selected}
                  onToggle={toggleSelect}
                  onToggleAll={toggleAll}
                />
              </div>
            )}

            {/* Out of Stock */}
            {outOfStock.length > 0 && (
              <div>
                <SectionHeader label="Out of Stock" count={outOfStock.length} colour={T.accent} />
                {outOfStock.some((p) => p.totalInventory === 0) && (
                  <div style={{
                    marginBottom: 10, padding: "8px 14px", borderRadius: 8,
                    background: "rgba(245,158,11,0.08)", border: "1px solid rgba(245,158,11,0.2)",
                    color: T.amber, fontSize: "0.76rem",
                  }}>
                    💡 Products may show "Sold Out" on the storefront if inventory was never activated. Select them and use <strong>Set In Stock</strong> to fix.
                  </div>
                )}
                <ProductTable
                  rows={outOfStock}
                  onEdit={openEdit}
                  dimmed
                  selected={selected}
                  onToggle={toggleSelect}
                  onToggleAll={toggleAll}
                />
              </div>
            )}

          </div>
        )}

        {/* Pagination */}
        {pageInfo.hasNextPage && (
          <div style={{ textAlign: "center", marginTop: "20px" }}>
            <button type="button"
              onClick={() => navigate("/app/inventory?cursor=" + pageInfo.endCursor + (filter !== "all" ? "&type=" + filter : ""))}
              style={{
                padding: "10px 28px", background: T.surface2,
                border: "1px solid rgba(255,255,255,0.07)", borderRadius: "10px",
                color: T.textFaint, fontWeight: 700, fontSize: "0.84rem",
                cursor: "pointer", outline: "none",
              }}
            >
              Load more →
            </button>
          </div>
        )}

      </div>
    </div>
  );
}

export const headers = (headersArgs) => boundary.headers(headersArgs);
