import { useState, useRef, useCallback, useEffect } from "react";
import { useFetcher, useNavigate } from "react-router";
import { useAppBridge } from "@shopify/app-bridge-react";
import { boundary } from "@shopify/shopify-app-react-router/server";
import { authenticate } from "../shopify.server";

// ─── loader ──────────────────────────────────────────────────────────────────
export const loader = async ({ request }) => {
  await authenticate.admin(request);
  return null;
};

// ─── action ──────────────────────────────────────────────────────────────────
export const action = async ({ request }) => {
  const { admin, session } = await authenticate.admin(request);
  const formData = await request.formData();
  const intent   = formData.get("intent");

  // ── AI description ─────────────────────────────────────────────────────────
  if (intent === "generate-description") {
    const title    = formData.get("title")    || "";
    const category = formData.get("category") || "Single";
    const grade    = formData.get("grade")    || "";

    const prompt = grade
      ? `Write a compelling 2–3 sentence product description for a Pokémon trading card.
Card: "${title}", Category: ${category}, Grade: ${grade}.
Focus on condition, rarity, and collector/investment appeal. Return only the description, no quotes.`
      : `Write a compelling 2–3 sentence product description for a Pokémon trading card.
Card: "${title}", Category: ${category}.
Focus on artwork, rarity, and collector appeal. Return only the description, no quotes.`;

    try {
      const aiRes = await fetch("https://api.anthropic.com/v1/messages", {
        method: "POST",
        headers: {
          "x-api-key": process.env.ANTHROPIC_API_KEY || "",
          "anthropic-version": "2023-06-01",
          "content-type": "application/json",
        },
        body: JSON.stringify({
          model: "claude-opus-4-5",
          max_tokens: 256,
          messages: [{ role: "user", content: prompt }],
        }),
      });
      if (!aiRes.ok) throw new Error(`Anthropic error: ${aiRes.status}`);
      const aiData = await aiRes.json();
      return { intent: "generate-description", description: aiData.content?.[0]?.text?.trim() || "" };
    } catch (err) {
      return { intent: "generate-description", error: err.message };
    }
  }

  // ── Create product ─────────────────────────────────────────────────────────
  const title        = formData.get("title")?.trim();
  const category     = formData.get("category")    || "Singles";
  const grade        = formData.get("grade")        || "";
  const condition    = formData.get("condition")    || "";
  const sealedSubcat = formData.get("sealedSubcat") || "";
  const price        = formData.get("price")        || "0.00";
  const quantity     = parseInt(formData.get("quantity") || "1", 10);
  const isPreorder   = formData.get("isPreorder") === "true";
  const releaseDate  = formData.get("releaseDate")  || "";
  const description  = formData.get("description")  || "";
  const setName      = formData.get("setName")?.trim() || "";
  const imageFile    = formData.get("image");

  if (!title) return { error: "Card name is required." };
  if (!price || isNaN(Number(price)) || Number(price) <= 0)
    return { error: "Please enter a valid price." };

  try {
    // Build tags
    const tags = [category.toLowerCase()];
    if (category === "Graded"  && grade)        tags.push(grade.toLowerCase().replace(/\s+/g, "-"));
    if (category === "Singles" && condition)    tags.push(condition.toLowerCase().replace(/\s+/g, "-"));
    if (category === "Sealed"  && sealedSubcat) tags.push(sealedSubcat.toLowerCase().replace(/\s+/g, "-"));
    if (setName)      tags.push("set-" + setName.toLowerCase().replace(/\s+/g, "-"));
    if (isPreorder)   tags.push("pre-order");

    // 1. Create product (no media yet — we'll attach image separately)
    const createRes = await admin.graphql(`#graphql
      mutation productCreate($product: ProductCreateInput!) {
        productCreate(product: $product) {
          product {
            id title handle
            variants(first: 1) { edges { node { id inventoryItem { id } } } }
          }
          userErrors { field message }
        }
      }
    `, {
      variables: {
        product: {
          title,
          descriptionHtml: description ? `<p>${description.replace(/\n/g, "</p><p>")}</p>` : "",
          productType: category,
          tags,
          status: "ACTIVE",
        },
      },
    });

    const createData   = await createRes.json();
    const createErrors = createData.data?.productCreate?.userErrors;
    if (createErrors?.length) return { error: `Product error: ${createErrors[0].message}` };

    const product = createData.data?.productCreate?.product;
    if (!product) return { error: "Failed to create product." };

    // Numeric ID used for REST calls
    const numericId = product.id.replace("gid://shopify/Product/", "");

    // 2. Publish to Online Store sales channel via publishablePublish
    try {
      // Find the Online Store publication ID
      const pubListRes  = await admin.graphql(`#graphql
        query { publications(first: 10) { edges { node { id name } } } }
      `);
      const pubListData = await pubListRes.json();
      const onlineStore = pubListData.data?.publications?.edges?.find(
        (e) => e.node.name === "Online Store"
      )?.node;

      if (onlineStore) {
        await admin.graphql(`#graphql
          mutation publishProduct($id: ID!, $input: [PublicationInput!]!) {
            publishablePublish(id: $id, input: $input) {
              userErrors { field message }
            }
          }
        `, {
          variables: {
            id: product.id,
            input: [{ publicationId: onlineStore.id }],
          },
        });
      } else {
        // Fallback: REST publish
        await fetch(
          `https://${session.shop}/admin/api/2025-01/products/${numericId}.json`,
          {
            method: "PUT",
            headers: {
              "X-Shopify-Access-Token": session.accessToken,
              "Content-Type": "application/json",
            },
            body: JSON.stringify({ product: { id: numericId, published: true } }),
          }
        );
      }
    } catch (pubErr) {
      console.error("Publish step failed:", pubErr.message);
    }

    // 3. Set price on default variant
    const variantEdge      = product.variants.edges[0]?.node;
    const variantId        = variantEdge?.id;
    const inventoryItemId  = variantEdge?.inventoryItem?.id;

    if (variantId) {
      await admin.graphql(`#graphql
        mutation setPrice($productId: ID!, $variants: [ProductVariantsBulkInput!]!) {
          productVariantsBulkUpdate(productId: $productId, variants: $variants) {
            userErrors { field message }
          }
        }
      `, {
        variables: {
          productId: product.id,
          variants: [{ id: variantId, price: String(Number(price).toFixed(2)) }],
        },
      });
    }

    // 3a. Save release date metafield for pre-orders
    if (isPreorder && releaseDate) {
      try {
        await admin.graphql(`#graphql
          mutation saveReleaseDate($input: ProductInput!) {
            productUpdate(input: $input) {
              userErrors { field message }
            }
          }
        `, {
          variables: {
            input: {
              id: product.id,
              metafields: [{
                namespace: "custom",
                key: "release_date",
                value: releaseDate,
                type: "single_line_text_field",
              }],
            },
          },
        });
      } catch (mfErr) {
        console.error("Metafield save failed:", mfErr.message);
      }
    }

    // 3b. Enable tracking, activate at location, then set quantity
    if (inventoryItemId) {
      try {
        // Get first location
        const locRes     = await admin.graphql(`#graphql
          query { locations(first: 1) { edges { node { id } } } }
        `);
        const locData    = await locRes.json();
        const locationId = locData.data?.locations?.edges?.[0]?.node?.id;

        if (locationId) {
          // Step 1: enable tracking
          await admin.graphql(`#graphql
            mutation enableTracking($id: ID!, $input: InventoryItemInput!) {
              inventoryItemUpdate(id: $id, input: $input) {
                userErrors { field message }
              }
            }
          `, {
            variables: { id: inventoryItemId, input: { tracked: true } },
          });

          // Step 2: activate the inventory item at this location (required before setting qty)
          await admin.graphql(`#graphql
            mutation activate($inventoryItemId: ID!, $locationId: ID!) {
              inventoryActivate(inventoryItemId: $inventoryItemId, locationId: $locationId) {
                userErrors { field message }
              }
            }
          `, {
            variables: { inventoryItemId, locationId },
          });

          // Step 3: set the on-hand quantity
          if (quantity > 0) {
            await admin.graphql(`#graphql
              mutation setQty($input: InventorySetOnHandQuantitiesInput!) {
                inventorySetOnHandQuantities(input: $input) {
                  userErrors { field message }
                }
              }
            `, {
              variables: {
                input: {
                  reason: "received",
                  setQuantities: [{ inventoryItemId, locationId, quantity }],
                },
              },
            });
          }
        }
      } catch (qtyErr) {
        console.error("Inventory setup failed:", qtyErr.message);
      }
    }

    // 4. Attach image via REST (base64) — server-to-server, no CORS issues
    let imageWarning = null;
    if (imageFile && imageFile.size > 0) {
      try {
        const arrayBuffer = await imageFile.arrayBuffer();
        const base64      = Buffer.from(arrayBuffer).toString("base64");

        const imgRes = await fetch(
          `https://${session.shop}/admin/api/2025-01/products/${numericId}/images.json`,
          {
            method: "POST",
            headers: {
              "X-Shopify-Access-Token": session.accessToken,
              "Content-Type": "application/json",
            },
            body: JSON.stringify({
              image: {
                attachment: base64,
                filename: imageFile.name || "card.jpg",
              },
            }),
          }
        );
        if (!imgRes.ok) {
          const imgErr = await imgRes.text();
          console.error("Image attach failed:", imgRes.status, imgErr);
          imageWarning = `Image could not be attached (${imgRes.status}) — product was created without it.`;
        }
      } catch (imgErr) {
        console.error("Image exception:", imgErr.message);
        imageWarning = "Image upload failed — product was created without it.";
      }
    }

    // 5. Add to collection
    const colRes = await admin.graphql(`#graphql
      query findCollection($query: String!) {
        collections(first: 1, query: $query) {
          edges { node { id } }
        }
      }
    `, { variables: { query: `title:${category}` } });

    const colData = await colRes.json();
    let collectionId = colData.data?.collections?.edges?.[0]?.node?.id;

    if (!collectionId) {
      const newColRes = await admin.graphql(`#graphql
        mutation collectionCreate($input: CollectionInput!) {
          collectionCreate(input: $input) {
            collection { id }
            userErrors { field message }
          }
        }
      `, {
        variables: {
          input: {
            title: category,
            descriptionHtml: `${category} Pokémon cards from Vault 151.`,
          },
        },
      });
      collectionId = (await newColRes.json()).data?.collectionCreate?.collection?.id;
    }

    if (collectionId) {
      await admin.graphql(`#graphql
        mutation addToCollection($id: ID!, $productIds: [ID!]!) {
          collectionAddProducts(id: $id, productIds: $productIds) {
            userErrors { field message }
          }
        }
      `, { variables: { id: collectionId, productIds: [product.id] } });
    }

    return {
      success: true,
      imageWarning,
      isPreorder,
      releaseDate,
      product: { id: product.id, title: product.title, handle: product.handle },
    };
  } catch (err) {
    return { error: `Unexpected error: ${err.message}` };
  }
};

// ─── Design tokens ────────────────────────────────────────────────────────────
const T = {
  bg:         "#0a0a0a",
  surface:    "#111111",
  surface2:   "#161616",
  surface3:   "#1e1e1e",
  border:     "rgba(255,255,255,0.07)",
  borderSolid:"#2a2a2a",
  accent:     "#C42B2B",
  accentGlow: "rgba(196,43,43,0.15)",
  text:       "#EDE0C8",
  textFaint:  "#888888",
  textMuted:  "#555555",
  green:      "#10b981",
  amber:      "#f59e0b",
  blue:       "#60a5fa",
  teal:       "#06b6d4",
  purple:     "#a78bfa",
};

// ─── Shared styles ────────────────────────────────────────────────────────────
const S = {
  card: {
    background: T.surface2,
    border: `1px solid ${T.border}`,
    borderRadius: "12px",
    padding: "20px",
    overflow: "hidden",
  },
  label: {
    display: "block",
    fontSize: "0.72rem",
    fontWeight: 700,
    textTransform: "uppercase",
    letterSpacing: "0.12em",
    color: T.textMuted,
    marginBottom: "8px",
  },
  input: {
    width: "100%",
    background: T.surface,
    border: `1px solid ${T.borderSolid}`,
    borderRadius: "10px",
    padding: "11px 14px",
    color: T.text,
    fontSize: "0.92rem",
    outline: "none",
    boxSizing: "border-box",
    fontFamily: "inherit",
    transition: "border-color 0.15s",
  },
  textarea: {
    width: "100%",
    background: T.surface,
    border: `1px solid ${T.borderSolid}`,
    borderRadius: "10px",
    padding: "11px 14px",
    color: T.text,
    fontSize: "0.9rem",
    outline: "none",
    boxSizing: "border-box",
    fontFamily: "inherit",
    resize: "vertical",
    minHeight: "110px",
    lineHeight: 1.6,
    transition: "border-color 0.15s",
  },
  sectionHeading: {
    fontSize: "0.72rem",
    fontWeight: 700,
    textTransform: "uppercase",
    letterSpacing: "0.14em",
    color: T.textMuted,
    marginBottom: "16px",
    paddingBottom: "10px",
    borderBottom: `1px solid ${T.border}`,
  },
};

// ─── Button factory helpers ───────────────────────────────────────────────────
const catBtn = (active) => ({
  flex: 1,
  padding: "12px 10px",
  border: `2px solid ${active ? T.accent : T.border}`,
  borderRadius: "12px",
  background: active ? T.accent : T.surface,
  color: active ? "#fff" : T.textFaint,
  fontWeight: 800,
  fontSize: "0.82rem",
  textTransform: "uppercase",
  letterSpacing: "0.08em",
  cursor: "pointer",
  transition: "all 0.15s",
  textAlign: "center",
});

const pillBtn = (active, colour) => ({
  padding: "6px 14px",
  border: `1px solid ${active ? colour : T.border}`,
  borderRadius: "20px",
  background: active ? colour + "22" : T.surface,
  color: active ? colour : T.textFaint,
  fontWeight: 700,
  fontSize: "0.78rem",
  cursor: "pointer",
  transition: "all 0.15s",
  outline: "none",
});

const coBtn = (active) => ({
  padding: "9px 20px",
  border: `2px solid ${active ? T.amber : T.border}`,
  borderRadius: "10px",
  background: active ? T.amber + "22" : T.surface,
  color: active ? T.amber : T.textFaint,
  fontWeight: 800,
  fontSize: "0.82rem",
  letterSpacing: "0.06em",
  cursor: "pointer",
  transition: "all 0.15s",
});

const gradeBtn = (active) => ({
  padding: "6px 14px",
  border: `1px solid ${active ? T.amber : T.border}`,
  borderRadius: "20px",
  background: active ? T.amber + "22" : T.surface,
  color: active ? T.amber : T.textFaint,
  fontWeight: 700,
  fontSize: "0.78rem",
  cursor: "pointer",
  transition: "all 0.15s",
});

// ─── Constants ────────────────────────────────────────────────────────────────
const CATEGORIES        = ["Singles", "Graded", "Sealed"];
const CAT_ICONS         = { Singles: "🃏", Graded: "🏆", Sealed: "📦" };
const GRADING_COMPANIES = ["PSA", "CGC", "ACE", "TAG"];
const GRADES_BY_COMPANY = {
  PSA: ["10", "9.5", "9", "8.5", "8", "7", "6"],
  CGC: ["Pristine 10", "10", "9.5", "9", "8.5", "8"],
  ACE: ["10", "9.5", "9", "8.5", "8"],
  TAG: ["Pristine 10", "10", "9.5", "9", "8.5", "8"],
};
const CONDITIONS     = ["Mint", "Near Mint", "Lightly Played", "Moderately Played"];
const SEALED_SUBCATS = ["Booster Pack", "Booster Bundle", "ETB", "Other"];

// ─── Component ────────────────────────────────────────────────────────────────
export default function AddProduct() {
  const shopify        = useAppBridge();
  const navigate       = useNavigate();
  const productFetcher = useFetcher();
  const aiDescFetcher  = useFetcher();

  const isSubmitting = productFetcher.state !== "idle";
  const isGenerating = aiDescFetcher.state !== "idle";
  const actionData   = productFetcher.data;

  const [category,     setCategory]     = useState("Singles");
  const [gradingCo,    setGradingCo]    = useState("PSA");
  const [gradeNum,     setGradeNum]     = useState("10");
  const [condition,    setCondition]    = useState("Near Mint");
  const [sealedSubcat, setSealedSubcat] = useState("Booster Pack");
  const [isPreorder,   setIsPreorder]   = useState(false);
  const [releaseDate,  setReleaseDate]  = useState("");
  const [imageFile,    setImageFile]    = useState(null);
  const [imagePreview, setImagePreview] = useState(null);
  const [dragActive,   setDragActive]   = useState(false);
  const [description,  setDescription]  = useState("");
  const [title,        setTitle]        = useState("");
  const [quantity,     setQuantity]     = useState(1);
  const [setName,      setSetName]      = useState("");

  const fileInputRef = useRef(null);

  // Sync AI description
  useEffect(() => {
    if (aiDescFetcher.data?.description) setDescription(aiDescFetcher.data.description);
  }, [aiDescFetcher.data?.description]);

  // Toast on success
  useEffect(() => {
    if (actionData?.success) shopify.toast?.show(`✓ ${actionData.product.title} added!`);
  }, [actionData?.success]);

  // ── Image handling ──────────────────────────────────────────────────────────
  const handleFile = useCallback((file) => {
    if (!file || !file.type.startsWith("image/")) return;
    setImageFile(file);
    const reader = new FileReader();
    reader.onload = (e) => setImagePreview(e.target.result);
    reader.readAsDataURL(file);
  }, []);

  const onDrop = useCallback((e) => {
    e.preventDefault();
    setDragActive(false);
    handleFile(e.dataTransfer.files[0]);
  }, [handleFile]);

  function removeImage() {
    setImageFile(null);
    setImagePreview(null);
    if (fileInputRef.current) fileInputRef.current.value = "";
  }

  // ── Submit ──────────────────────────────────────────────────────────────────
  function handleSubmit(e) {
    e.preventDefault();
    const fd = new FormData();
    fd.append("intent",       "create-product");
    fd.append("category",    category);
    fd.append("grade",       category === "Graded" ? (gradingCo + " " + gradeNum) : "");
    fd.append("condition",   condition);
    fd.append("sealedSubcat", sealedSubcat);
    fd.append("isPreorder",  String(isPreorder));
    fd.append("releaseDate", releaseDate);
    fd.append("title",       title);
    fd.append("price",       e.currentTarget.price.value);
    fd.append("quantity",    String(quantity));
    fd.append("description", description);
    fd.append("setName",     setName);
    if (imageFile) fd.append("image", imageFile);
    productFetcher.submit(fd, { method: "POST", encType: "multipart/form-data" });
  }

  function resetForm() {
    removeImage();
    setTitle("");
    setDescription("");
    setQuantity(1);
    setIsPreorder(false);
    setReleaseDate("");
    setSetName("");
  }

  // ── Grade badge label ───────────────────────────────────────────────────────
  const gradeBadge = `${gradingCo} ${gradeNum}`;

  // ─── Render ─────────────────────────────────────────────────────────────────
  return (
    <div style={{ background: T.bg, flex: 1 }}>
      {/* Page header */}
      <div style={{
        display: "flex", alignItems: "center", justifyContent: "space-between",
        padding: "20px 32px", borderBottom: `1px solid ${T.border}`,
      }}>
        <div>
          <h1 style={{ margin: 0, color: "#EDE0C8", fontSize: "1.6rem", fontWeight: 800, letterSpacing: "0.1em", textTransform: "uppercase" }}>
            Add Product
          </h1>
          <p style={{ margin: "3px 0 0", color: T.textMuted, fontSize: "0.8rem" }}>
            {category === "Graded"
              ? ("Graded — " + gradeBadge)
              : category === "Singles"
                ? ("Singles — " + condition)
                : ("Sealed — " + sealedSubcat)}
          </p>
        </div>
      </div>

      <div style={{ padding: "24px 32px" }}>
        <form onSubmit={handleSubmit}>
          <div style={{ display: "grid", gridTemplateColumns: "1fr 340px", gap: "20px", alignItems: "start" }}>

              {/* ── Left column ─────────────────────────────────────────── */}
              <div style={{ display: "flex", flexDirection: "column", gap: "20px" }}>

                {/* Alerts */}
                {actionData?.success && (
                  <div style={{
                    background: T.green + "18",
                    border: `1px solid ${T.green}55`,
                    borderRadius: "12px",
                    padding: "16px 20px",
                    display: "flex",
                    alignItems: "center",
                    justifyContent: "space-between",
                    gap: "16px",
                  }}>
                    <div>
                      <div style={{ color: T.green, fontWeight: 700, fontSize: "0.95rem" }}>
                        ✓ <strong>{actionData.product.title}</strong> added to <strong>{category}</strong>
                      </div>
                      {actionData.imageWarning && (
                        <div style={{ color: T.amber, fontSize: "0.82rem", marginTop: "4px" }}>
                          ⚠ {actionData.imageWarning}
                        </div>
                      )}
                    </div>
                    <button type="button"
                      style={{
                        padding: "7px 16px",
                        borderRadius: "8px",
                        border: `1px solid ${T.accent}55`,
                        background: "transparent",
                        color: T.accent,
                        fontWeight: 700,
                        fontSize: "0.8rem",
                        cursor: "pointer",
                      }}
                      onClick={resetForm}>
                      + Add another
                    </button>
                  </div>
                )}

                {actionData?.error && (
                  <div style={{
                    background: T.accent + "18",
                    border: `1px solid ${T.accent}55`,
                    borderRadius: "12px",
                    padding: "14px 20px",
                    color: "#ff6b6b",
                    fontWeight: 600,
                  }}>
                    ✕ {actionData.error}
                  </div>
                )}

                {/* Category */}
                <div style={S.card}>
                  <div style={S.sectionHeading}>Category</div>
                  <div style={{ display: "flex", gap: "10px" }}>
                    {CATEGORIES.map((cat) => (
                      <button key={cat} type="button" style={catBtn(category === cat)}
                        onClick={() => setCategory(cat)}>
                        <div style={{ fontSize: "1.4rem", marginBottom: "4px" }}>{CAT_ICONS[cat]}</div>
                        <div>{cat}</div>
                      </button>
                    ))}
                  </div>

                  {/* Singles — condition */}
                  {category === "Singles" && (
                    <div style={{ marginTop: "20px" }}>
                      <div style={{ ...S.label, marginBottom: "10px" }}>Condition</div>
                      <div style={{ display: "flex", flexWrap: "wrap", gap: "8px" }}>
                        {CONDITIONS.map((c) => (
                          <button key={c} type="button"
                            style={pillBtn(condition === c, T.green)}
                            onClick={() => setCondition(c)}>{c}</button>
                        ))}
                      </div>
                    </div>
                  )}

                  {/* Graded — company + grade */}
                  {category === "Graded" && (
                    <div style={{ marginTop: "20px", display: "flex", flexDirection: "column", gap: "16px" }}>
                      <div>
                        <div style={S.label}>Grading Company</div>
                        <div style={{ display: "flex", gap: "8px" }}>
                          {GRADING_COMPANIES.map((co) => (
                            <button key={co} type="button"
                              style={coBtn(gradingCo === co)}
                              onClick={() => { setGradingCo(co); setGradeNum(GRADES_BY_COMPANY[co][0]); }}>
                              {co}
                            </button>
                          ))}
                        </div>
                      </div>
                      <div>
                        <div style={{ ...S.label, marginBottom: "10px" }}>
                          Grade —{" "}
                          <span style={{ color: T.amber, textTransform: "none", letterSpacing: 0 }}>
                            {gradeBadge}
                          </span>
                        </div>
                        <div style={{ display: "flex", flexWrap: "wrap", gap: "8px" }}>
                          {GRADES_BY_COMPANY[gradingCo].map((g) => (
                            <button key={g} type="button" style={gradeBtn(gradeNum === g)}
                              onClick={() => setGradeNum(g)}>{g}</button>
                          ))}
                        </div>
                      </div>
                    </div>
                  )}

                  {/* Sealed — subcategory + pre-order */}
                  {category === "Sealed" && (
                    <div style={{ marginTop: "20px", display: "flex", flexDirection: "column", gap: "16px" }}>
                      <div>
                        <div style={{ ...S.label, marginBottom: "10px" }}>Type</div>
                        <div style={{ display: "flex", flexWrap: "wrap", gap: "8px" }}>
                          {SEALED_SUBCATS.map((s) => (
                            <button key={s} type="button"
                              style={pillBtn(sealedSubcat === s, T.teal)}
                              onClick={() => setSealedSubcat(s)}>{s}</button>
                          ))}
                        </div>
                      </div>

                      {/* Pre-order toggle */}
                      <div>
                        <div style={{ ...S.label, marginBottom: "10px" }}>Pre-order</div>
                        <button type="button"
                          onClick={() => { setIsPreorder(!isPreorder); if (isPreorder) setReleaseDate(""); }}
                          style={{
                            display: "flex", alignItems: "center", gap: "10px",
                            padding: "10px 16px",
                            background: isPreorder ? "rgba(168,85,247,0.12)" : T.surface,
                            border: isPreorder ? "1px solid rgba(168,85,247,0.5)" : ("1px solid " + T.borderSolid),
                            borderRadius: "10px",
                            cursor: "pointer", outline: "none", transition: "all 0.15s",
                          }}>
                          <div style={{
                            width: 36, height: 20, borderRadius: 10, position: "relative",
                            background: isPreorder ? "#a855f7" : T.borderSolid,
                            transition: "background 0.2s", flexShrink: 0,
                          }}>
                            <div style={{
                              position: "absolute", top: 2,
                              left: isPreorder ? 18 : 2,
                              width: 16, height: 16,
                              borderRadius: "50%", background: "#fff",
                              transition: "left 0.2s",
                            }} />
                          </div>
                          <div style={{ textAlign: "left" }}>
                            <div style={{ color: isPreorder ? "#a855f7" : T.text, fontWeight: 700, fontSize: "0.86rem" }}>
                              {isPreorder ? "Pre-order enabled" : "Enable pre-order"}
                            </div>
                            <div style={{ color: T.textMuted, fontSize: "0.75rem" }}>
                              Customers can buy now, receive on release
                            </div>
                          </div>
                        </button>

                        {/* Release date picker */}
                        {isPreorder && (
                          <div style={{ marginTop: "12px" }}>
                            <label htmlFor="releaseDate" style={S.label}>Release Date</label>
                            <input
                              id="releaseDate"
                              type="date"
                              value={releaseDate}
                              onChange={(e) => setReleaseDate(e.target.value)}
                              min={new Date().toISOString().split("T")[0]}
                              style={{
                                ...S.input,
                                colorScheme: "dark",
                                width: "200px",
                              }}
                            />
                          </div>
                        )}
                      </div>
                    </div>
                  )}
                </div>

                {/* Card Details */}
                <div style={S.card}>
                  <div style={S.sectionHeading}>{category === "Sealed" ? "Product Details" : "Card Details"}</div>
                  <div style={{ display: "flex", flexDirection: "column", gap: "16px" }}>
                    <div>
                      <label htmlFor="setName" style={S.label}>Set / Series</label>
                      <input
                        id="setName"
                        name="setName"
                        type="text"
                        placeholder="e.g. Chaos Rising, Scarlet & Violet 151"
                        value={setName}
                        onChange={(e) => setSetName(e.target.value)}
                        style={S.input}
                      />
                    </div>
                    <div>
                      <label htmlFor="title" style={S.label}>{category === "Sealed" ? "Product Name *" : "Card Name *"}</label>
                      <input id="title" name="title" type="text" required
                        placeholder={
                          category === "Singles" ? "e.g. Charizard ex 199/165"
                          : category === "Graded" ? "e.g. Umbreon VMAX Alt Art 215/196"
                          : "e.g. Scarlet & Violet 151 Booster Box"
                        }
                        value={title}
                        onChange={(e) => setTitle(e.target.value)}
                        style={S.input} />
                    </div>
                    <div style={{ display: "grid", gridTemplateColumns: "1fr 140px", gap: "12px" }}>
                      <div>
                        <label htmlFor="price" style={S.label}>Price (£) *</label>
                        <div style={{ position: "relative" }}>
                          <span style={{
                            position: "absolute", left: "14px", top: "50%",
                            transform: "translateY(-50%)", color: T.textMuted, fontWeight: 700,
                          }}>£</span>
                          <input id="price" name="price" type="number" min="0.01" step="0.01" required
                            placeholder="0.00"
                            style={{ ...S.input, paddingLeft: "30px" }} />
                        </div>
                      </div>
                      <div>
                        <label htmlFor="quantity" style={S.label}>Quantity</label>
                        <div style={{ display: "flex", alignItems: "center", gap: "0" }}>
                          <button type="button"
                            onClick={() => setQuantity((q) => Math.max(1, q - 1))}
                            style={{
                              width: "38px", height: "42px",
                              background: T.surface2, border: `1px solid ${T.border}`,
                              borderRight: "none", borderRadius: "10px 0 0 10px",
                              color: T.text, fontSize: "1.1rem", cursor: "pointer",
                              display: "flex", alignItems: "center", justifyContent: "center",
                              outline: "none",
                            }}>−</button>
                          <input
                            id="quantity" name="quantity" type="number"
                            min="1" step="1"
                            value={quantity}
                            onChange={(e) => setQuantity(Math.max(1, parseInt(e.target.value) || 1))}
                            style={{
                              ...S.input,
                              borderRadius: 0,
                              textAlign: "center",
                              width: "60px",
                              padding: "11px 4px",
                              flexShrink: 0,
                            }} />
                          <button type="button"
                            onClick={() => setQuantity((q) => q + 1)}
                            style={{
                              width: "38px", height: "42px",
                              background: T.surface2, border: `1px solid ${T.border}`,
                              borderLeft: "none", borderRadius: "0 10px 10px 0",
                              color: T.text, fontSize: "1.1rem", cursor: "pointer",
                              display: "flex", alignItems: "center", justifyContent: "center",
                              outline: "none",
                            }}>+</button>
                        </div>
                      </div>
                    </div>
                  </div>
                </div>

                {/* Description */}
                <div style={S.card}>
                  <div style={S.sectionHeading}>Description</div>
                  <textarea name="description"
                    placeholder={category === "Sealed" ? "Describe the product — contents, set, edition, what makes it special..." : "Describe the card — condition, set, rarity, what makes it special..."}
                    style={S.textarea}
                    value={description}
                    onChange={(e) => setDescription(e.target.value)}
                    rows={4} />
                  <div style={{ display: "flex", alignItems: "center", gap: "10px", marginTop: "12px" }}>
                    <button type="button" disabled={!title || isGenerating}
                      style={{
                        padding: "9px 18px",
                        borderRadius: "8px",
                        border: `1px solid ${T.purple}55`,
                        background: isGenerating ? T.surface : T.purple + "15",
                        color: !title ? T.textMuted : T.purple,
                        fontWeight: 700,
                        fontSize: "0.82rem",
                        cursor: !title ? "not-allowed" : "pointer",
                        display: "flex",
                        alignItems: "center",
                        gap: "6px",
                        transition: "all 0.15s",
                        outline: "none",
                      }}
                      onClick={() => {
                        const fd = new FormData();
                        fd.append("intent", "generate-description");
                        fd.append("title", title);
                        fd.append("category", category);
                        if (category === "Graded") fd.append("grade", gradeBadge);
                        aiDescFetcher.submit(fd, { method: "POST" });
                      }}>
                      {isGenerating ? "✨ Generating..." : "✨ Generate with AI"}
                    </button>
                    {!title && (
                      <span style={{ fontSize: "0.78rem", color: T.textMuted }}>Enter card name first</span>
                    )}
                    {aiDescFetcher.data?.error && (
                      <span style={{ fontSize: "0.78rem", color: "#ff6b6b" }}>
                        AI error: {aiDescFetcher.data.error}
                      </span>
                    )}
                  </div>
                </div>

              </div>

              {/* ── Right column — image + submit ──────────────────────── */}
              <div style={{ display: "flex", flexDirection: "column", gap: "20px" }}>

                {/* Image upload */}
                <div style={S.card}>
                  <div style={S.sectionHeading}>Card Image</div>
                  <input ref={fileInputRef} type="file" accept="image/*" style={{ display: "none" }}
                    onChange={(e) => handleFile(e.target.files[0])} />

                  {imagePreview ? (
                    <div style={{ display: "flex", flexDirection: "column", gap: "12px" }}>
                      <div style={{
                        borderRadius: "12px",
                        overflow: "hidden",
                        border: `1px solid ${T.border}`,
                        background: T.surface,
                        aspectRatio: "3/4",
                      }}>
                        <img src={imagePreview} alt="Preview"
                          style={{ width: "100%", height: "100%", objectFit: "cover", display: "block" }} />
                      </div>
                      <div style={{ color: T.green, fontWeight: 600, fontSize: "0.85rem" }}>
                        ✓ {imageFile?.name}
                      </div>
                      <div style={{ color: T.textMuted, fontSize: "0.78rem" }}>
                        {imageFile && `${(imageFile.size / 1024).toFixed(0)} KB`}
                      </div>
                      <div style={{ display: "flex", gap: "8px" }}>
                        <button type="button"
                          style={{
                            flex: 1, padding: "8px", borderRadius: "8px",
                            border: `1px solid ${T.border}`, background: T.surface,
                            color: T.textFaint, fontSize: "0.8rem", fontWeight: 600,
                            cursor: "pointer",
                          }}
                          onClick={() => fileInputRef.current?.click()}>
                          Change
                        </button>
                        <button type="button"
                          style={{
                            flex: 1, padding: "8px", borderRadius: "8px",
                            border: `1px solid ${T.accent}44`, background: "transparent",
                            color: T.accent, fontSize: "0.8rem", fontWeight: 600,
                            cursor: "pointer",
                          }}
                          onClick={removeImage}>
                          Remove
                        </button>
                      </div>
                    </div>
                  ) : (
                    <div
                      onClick={() => fileInputRef.current?.click()}
                      onDragOver={(e) => { e.preventDefault(); setDragActive(true); }}
                      onDragLeave={() => setDragActive(false)}
                      onDrop={onDrop}
                      style={{
                        border: `2px dashed ${dragActive ? T.accent : T.border}`,
                        borderRadius: "12px",
                        padding: "40px 20px",
                        textAlign: "center",
                        cursor: "pointer",
                        transition: "border-color 0.2s, background 0.2s",
                        background: dragActive ? T.accentGlow : T.surface,
                        display: "flex",
                        flexDirection: "column",
                        alignItems: "center",
                        gap: "10px",
                      }}>
                      <div style={{ fontSize: "2.8rem" }}>📸</div>
                      <div style={{ color: T.text, fontWeight: 600, fontSize: "0.9rem" }}>
                        Drop card photo here
                      </div>
                      <div style={{ color: T.accent, fontWeight: 700, fontSize: "0.82rem" }}>
                        or click to browse
                      </div>
                      <div style={{ color: T.textMuted, fontSize: "0.76rem" }}>
                        JPG · PNG · WebP — 800×1100px ideal
                      </div>
                    </div>
                  )}
                </div>

                {/* Submit card */}
                <div style={{
                  ...S.card,
                  background: "linear-gradient(135deg, #1a0a0a 0%, #1a1212 100%)",
                  border: `1px solid ${T.accent}44`,
                }}>
                  {/* Summary */}
                  <div style={{ marginBottom: "16px", display: "flex", flexDirection: "column", gap: "6px" }}>
                    {title && (
                      <div style={{ color: T.text, fontWeight: 700, fontSize: "0.95rem" }}>{title}</div>
                    )}
                    <div style={{ display: "flex", gap: "6px", flexWrap: "wrap" }}>
                      <span style={{
                        padding: "3px 10px", borderRadius: "20px", fontSize: "0.72rem",
                        fontWeight: 700, textTransform: "uppercase", letterSpacing: "0.08em",
                        background: T.accent + "22", color: T.accent, border: `1px solid ${T.accent}44`,
                      }}>
                        {category}
                      </span>
                      {category === "Graded" && (
                        <span style={{
                          padding: "3px 10px", borderRadius: "20px", fontSize: "0.72rem",
                          fontWeight: 700, textTransform: "uppercase",
                          background: T.amber + "22", color: T.amber, border: `1px solid ${T.amber}44`,
                        }}>
                          {gradeBadge}
                        </span>
                      )}
                      {category === "Singles" && (
                        <span style={{
                          padding: "3px 10px", borderRadius: "20px", fontSize: "0.72rem",
                          fontWeight: 700,
                          background: T.green + "22", color: T.green, border: `1px solid ${T.green}44`,
                        }}>
                          {condition}
                        </span>
                      )}
                      {category === "Sealed" && (
                        <span style={{
                          padding: "3px 10px", borderRadius: "20px", fontSize: "0.72rem",
                          fontWeight: 700,
                          background: T.teal + "22", color: T.teal, border: `1px solid ${T.teal}44`,
                        }}>
                          {sealedSubcat}
                        </span>
                      )}
                      {isPreorder && (
                        <span style={{
                          padding: "3px 10px", borderRadius: "20px", fontSize: "0.72rem",
                          fontWeight: 700,
                          background: "rgba(168,85,247,0.15)", color: "#a855f7",
                          border: "1px solid rgba(168,85,247,0.4)",
                        }}>
                          Pre-order{releaseDate ? (" — " + new Date(releaseDate + "T00:00:00").toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" })) : ""}
                        </span>
                      )}
                    </div>
                  </div>

                  <button type="submit" disabled={isSubmitting}
                    style={{
                      width: "100%",
                      padding: "14px",
                      border: "none",
                      borderRadius: "10px",
                      color: "#fff",
                      fontWeight: 800,
                      fontSize: "0.9rem",
                      textTransform: "uppercase",
                      letterSpacing: "0.08em",
                      cursor: isSubmitting ? "not-allowed" : "pointer",
                      background: isSubmitting
                        ? T.surface3
                        : `linear-gradient(135deg, ${T.accent} 0%, #9b1f1f 100%)`,
                      boxShadow: isSubmitting ? "none" : `0 4px 20px ${T.accent}55`,
                      transition: "all 0.2s",
                    }}>
                    {isSubmitting ? "Adding to store..." : "Add to Store →"}
                  </button>

                  {isSubmitting && (
                    <div style={{ textAlign: "center", color: T.textMuted, fontSize: "0.8rem", marginTop: "10px" }}>
                      {imageFile ? "Uploading image & creating product..." : "Creating product..."}
                    </div>
                  )}
                </div>

              </div>
            </div>
          </form>
        </div>
    </div>
  );
}

export const headers = (headersArgs) => boundary.headers(headersArgs);
