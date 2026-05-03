require("dotenv").config();

const express = require("express");
const cors = require("cors");
const fetch = require("node-fetch");

const app = express();

// ===============================
// ■ Stripe
// ===============================
const stripe = require("stripe")(process.env.STRIPE_SECRET);

// ===============================
// ★① webhook（最優先）
// ===============================
app.post("/webhook", express.raw({ type: "application/json" }), async (req, res) => {

    const sig = req.headers["stripe-signature"];

    let event;

    try {
        event = stripe.webhooks.constructEvent(
            req.body,
            sig,
            process.env.STRIPE_WEBHOOK_SECRET
        );
    } catch (err) {
        console.log("Webhook error:", err.message);
        return res.sendStatus(400);
    }

    console.log("イベント受信:", event.type);

    if (event.type !== "checkout.session.completed") {
        return res.json({ received: true });
    }

    try {
        const session = event.data.object;

        if (!session.metadata || !session.metadata.cart || !session.metadata.user_id) {
            console.log("metadata不足");
            return res.json({ received: true });
        }

        const user_id = session.metadata.user_id;
        const cart = JSON.parse(session.metadata.cart);

        for (const item of cart) {

            await fetch(
                `${process.env.SUPABASE_URL}/rest/v1/purchases`,
                {
                    method: "POST",
                    headers: {
                        apikey: process.env.SUPABASE_SERVICE_ROLE,
                        Authorization: `Bearer ${process.env.SUPABASE_SERVICE_ROLE}`,
                        "Content-Type": "application/json"
                    },
                    body: JSON.stringify({
                        product_id: item.id,
                        user_id: user_id
                    })
                }
            );
        }

        return res.json({ received: true });

    } catch (err) {
        console.log("Webhook内部エラー:", err);
        return res.status(500).json({ error: "webhook error" });
    }
});

// ===============================
// ★② 通常ミドルウェア
// ===============================
app.use(cors());
app.use(express.json());

// ===============================
// ★③ checkout API
// ===============================
app.post("/create-checkout-session", async (req, res) => {

    const { cart, successUrl, cancelUrl, user_id } = req.body;

    try {

        const line_items = cart.map(item => ({
            price_data: {
                currency: "jpy",
                product_data: {
                    name: item.name
                },
                unit_amount: item.price
            },
            quantity: 1
        }));

        const session = await stripe.checkout.sessions.create({
            payment_method_types: ["card"],
            mode: "payment",
            line_items,

            metadata: {
                user_id: user_id,
                cart: JSON.stringify(cart)
            },

            success_url: successUrl,
            cancel_url: cancelUrl
        });

        res.json({ url: session.url });

    } catch (error) {
        console.log(error);
        res.status(500).json({ error: "error" });
    }
});

// ===============================
// ★④ ダウンロード
// ===============================
app.get("/download/:id", async (req, res) => {

    const productId = req.params.id;

    const authHeader = req.headers.authorization;

    if (!authHeader) {
        return res.status(401).send("ログインしてください");
    }

    const token = authHeader.replace("Bearer ", "");

    // ユーザー取得
    const userRes = await fetch(
        `${process.env.SUPABASE_URL}/auth/v1/user`,
        {
            headers: {
                apikey: process.env.SUPABASE_KEY,
                Authorization: `Bearer ${token}`
            }
        }
    );

    const user = await userRes.json();

    if (!user || !user.id) {
        return res.status(401).send("ユーザー取得失敗");
    }

    const userId = user.id;

    // 購入チェック
    const result = await fetch(
        `${process.env.SUPABASE_URL}/rest/v1/purchases?product_id=eq.${productId}&user_id=eq.${userId}`,
        {
            headers: {
                apikey: process.env.SUPABASE_KEY,
                Authorization: `Bearer ${process.env.SUPABASE_SERVICE_ROLE}`
            }
        }
    );

    const purchases = await result.json();

    if (!purchases.length) {
        return res.status(403).send("未購入です");
    }

    // 商品取得
    const productRes = await fetch(
        `${process.env.SUPABASE_URL}/rest/v1/products?id=eq.${productId}&select=*`,
        {
            headers: {
                apikey: process.env.SUPABASE_KEY,
                Authorization: `Bearer ${process.env.SUPABASE_SERVICE_ROLE}`
            }
        }
    );

    const productData = await productRes.json();

    if (!productData.length) {
        return res.status(404).send("商品が見つかりません");
    }

    const product = productData[0];

    if (!product.file_url) {
        return res.status(500).send("file_urlがありません");
    }

    res.redirect(product.file_url);
});

// ===============================
// ★⑤ 起動
// ===============================
app.listen(3000, () => {
    console.log("Server running on port 3000");
});