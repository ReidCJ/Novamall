const express=require("express");
const {Pool}=require("pg");
const crypto=require("crypto");
const path=require("path");
const app=express();
app.use(express.json({limit:"7mb"}));
app.use(express.static(__dirname));
const pool=new Pool({connectionString:process.env.DATABASE_URL,ssl:process.env.DATABASE_URL?{rejectUnauthorized:false}:false});
const sessions=new Set();
const money=n=>Number(n);
async function init(){
 await pool.query(`CREATE TABLE IF NOT EXISTS products(id BIGSERIAL PRIMARY KEY,name TEXT NOT NULL,category TEXT NOT NULL,price NUMERIC(12,2) NOT NULL CHECK(price>0),description TEXT DEFAULT '',image_url TEXT DEFAULT '',active BOOLEAN DEFAULT TRUE,created_at TIMESTAMPTZ DEFAULT NOW())`);
 await pool.query(`CREATE TABLE IF NOT EXISTS orders(id BIGSERIAL PRIMARY KEY,customer_name TEXT NOT NULL,phone TEXT NOT NULL,address TEXT NOT NULL,notes TEXT DEFAULT '',items JSONB NOT NULL,total NUMERIC(12,2) NOT NULL,status TEXT DEFAULT 'New',created_at TIMESTAMPTZ DEFAULT NOW())`);
 const c=await pool.query("SELECT COUNT(*)::int AS n FROM products");
 if(!c.rows[0].n) await pool.query("INSERT INTO products(name,category,price,description) VALUES($1,$2,$3,$4),($5,$6,$7,$8),($9,$10,$11,$12)",["Add your first product","Lifestyle",299,"Replace this sample in the owner dashboard.","Home accessory","Home",249,"Sample listing to replace.","Travel accessory","Accessories",399,"Sample listing to replace."]);
}
function auth(req,res,next){const token=(req.headers.authorization||"").replace(/^Bearer /,"");if(!token||!sessions.has(token))return res.status(401).json({error:"Please sign in again."});next()}
app.get("/api/health",async(req,res)=>{try{await pool.query("SELECT 1");res.json({ok:true,database:"connected"})}catch(e){res.status(503).json({ok:false,database:"unavailable"})}});
app.get("/api/products",async(req,res)=>{try{const r=await pool.query("SELECT id,name,category,price,description,image_url FROM products WHERE active=true ORDER BY created_at DESC");res.json(r.rows)}catch(e){res.status(500).json({error:"Could not load products"})}});
app.post("/api/login",(req,res)=>{if(!process.env.ADMIN_PASSWORD)return res.status(503).json({error:"Owner login is not configured yet."});if(req.body.password!==process.env.ADMIN_PASSWORD)return res.status(401).json({error:"Incorrect password"});const token=crypto.randomBytes(32).toString("hex");sessions.add(token);res.json({token})});
app.post("/api/products",auth,async(req,res)=>{const {name,category,price,description,image_url}=req.body;if(!name||!category||!Number.isFinite(money(price))||money(price)<=0)return res.status(400).json({error:"Enter a product name, category and valid price."});try{const r=await pool.query("INSERT INTO products(name,category,price,description,image_url) VALUES($1,$2,$3,$4,$5) RETURNING *",[String(name).slice(0,120),String(category).slice(0,60),money(price),String(description||"").slice(0,500),String(image_url||"").slice(0,6500000)]);res.status(201).json(r.rows[0])}catch(e){res.status(500).json({error:"Could not save product"})}});
app.delete("/api/products/:id",auth,async(req,res)=>{try{await pool.query("UPDATE products SET active=false WHERE id=$1",[req.params.id]);res.json({ok:true})}catch(e){res.status(500).json({error:"Could not remove product"})}});
app.get("/api/orders",auth,async(req,res)=>{try{const r=await pool.query("SELECT * FROM orders ORDER BY created_at DESC LIMIT 200");res.json(r.rows)}catch(e){res.status(500).json({error:"Could not load orders"})}});
app.patch("/api/orders/:id",auth,async(req,res)=>{const allowed=["New","Confirmed","Paid","Dispatched","Completed","Cancelled"];if(!allowed.includes(req.body.status))return res.status(400).json({error:"Invalid status"});try{const r=await pool.query("UPDATE orders SET status=$1 WHERE id=$2 RETURNING *",[req.body.status,req.params.id]);res.json(r.rows[0]||{})}catch(e){res.status(500).json({error:"Could not update order"})}});
app.post("/api/orders",async(req,res)=>{const {name,phone,address,notes,items}=req.body;if(!name||!phone||!address||!Array.isArray(items)||!items.length)return res.status(400).json({error:"Please complete your contact and delivery details."});try{const ids=items.map(x=>Number(x.id));const found=await pool.query("SELECT id,name,price FROM products WHERE active=true AND id=ANY($1::bigint[])",[ids]);if(found.rows.length!==new Set(ids).size)return res.status(400).json({error:"A product in your cart is no longer available."});const lines=found.rows.map(p=>{const requested=items.find(x=>Number(x.id)===Number(p.id));const qty=Math.max(1,Math.min(20,Number(requested.qty)||1));return {id:p.id,name:p.name,price:Number(p.price),qty}});const total=lines.reduce((s,x)=>s+x.price*x.qty,0);const r=await pool.query("INSERT INTO orders(customer_name,phone,address,notes,items,total) VALUES($1,$2,$3,$4,$5,$6) RETURNING id,created_at,status,total",[String(name).slice(0,120),String(phone).slice(0,40),String(address).slice(0,500),String(notes||"").slice(0,500),JSON.stringify(lines),total]);res.status(201).json(r.rows[0])}catch(e){res.status(500).json({error:"Order could not be submitted. Please try again."})}});
app.get("*",(req,res)=>res.sendFile(path.join(__dirname,"index.html")));
const port=process.env.PORT||10000;
init().then(()=>app.listen(port,"0.0.0.0",()=>console.log("NovaMall running on "+port))).catch(e=>{console.error(e);process.exit(1)});
