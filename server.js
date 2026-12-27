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
async function notifySmsNewOrder(order,lines){
 const accountSid=process.env.TWILIO_ACCOUNT_SID;
 const authToken=process.env.TWILIO_AUTH_TOKEN;
 const recipient=process.env.SMS_TO;
 const from=process.env.TWILIO_FROM_NUMBER;
 const messagingServiceSid=process.env.TWILIO_MESSAGING_SERVICE_SID;
 if(!accountSid||!authToken||!recipient||(!from&&!messagingServiceSid)){
  console.log("SMS order alerts are not configured; order saved without notification.");
  return;
 }
 const itemText=(Array.isArray(lines)?lines:[]).map(x=>String(x.name)+" x"+String(x.qty)).join(", ").slice(0,500);
 const body="NovaMall: New order #"+order.id+". Customer: "+String(order.customer_name).slice(0,100)+". Phone: "+String(order.phone).slice(0,35)+". Items: "+itemText+". Total: R"+Number(order.total).toFixed(2)+". Check your owner dashboard for delivery details.";
 const params=new URLSearchParams({To:recipient,Body:body});
 if(messagingServiceSid)params.set("MessagingServiceSid",messagingServiceSid);
 else params.set("From",from);
 try{
  const response=await fetch("https://api.twilio.com/2010-04-01/Accounts/"+encodeURIComponent(accountSid)+"/Messages.json",{
   method:"POST",
   headers:{"Authorization":"Basic "+Buffer.from(accountSid+":"+authToken).toString("base64"),"Content-Type":"application/x-www-form-urlencoded"},
   body:params.toString()
  });
  const result=await response.json().catch(()=>({}));
  if(!response.ok)console.error("SMS order alert failed:",response.status,JSON.stringify(result));
  else console.log("SMS order alert sent for order",order.id);
 }catch(error){console.error("SMS order alert error:",error.message)}
}
async function init(){
 await pool.query(`CREATE TABLE IF NOT EXISTS products(id BIGSERIAL PRIMARY KEY,name TEXT NOT NULL,category TEXT NOT NULL,price NUMERIC(12,2) NOT NULL CHECK(price>0),description TEXT DEFAULT '',image_url TEXT DEFAULT '',active BOOLEAN DEFAULT TRUE,created_at TIMESTAMPTZ DEFAULT NOW())`);
 await pool.query(`ALTER TABLE products ADD COLUMN IF NOT EXISTS image_urls JSONB NOT NULL DEFAULT '[]'::jsonb`);
 await pool.query("DELETE FROM products WHERE name IN ('Add your first product','Home accessory','Travel accessory')");
 await pool.query(`CREATE TABLE IF NOT EXISTS orders(id BIGSERIAL PRIMARY KEY,customer_name TEXT NOT NULL,phone TEXT NOT NULL,address TEXT NOT NULL,notes TEXT DEFAULT '',items JSONB NOT NULL,total NUMERIC(12,2) NOT NULL,status TEXT DEFAULT 'New',created_at TIMESTAMPTZ DEFAULT NOW())`);
 await pool.query(`CREATE TABLE IF NOT EXISTS visitor_sessions(session_id TEXT PRIMARY KEY,last_seen TIMESTAMPTZ NOT NULL DEFAULT NOW())`);

}
function auth(req,res,next){const token=(req.headers.authorization||"").replace(/^Bearer /,"");if(!token||!sessions.has(token))return res.status(401).json({error:"Please sign in again."});next()}
app.get("/api/health",async(req,res)=>{try{await pool.query("SELECT 1");res.json({ok:true,database:"connected"})}catch(e){res.status(503).json({ok:false,database:"unavailable"})}});
app.get("/api/products",async(req,res)=>{try{const r=await pool.query("SELECT id,name,category,price,description,image_url,CASE WHEN jsonb_array_length(image_urls)>0 THEN image_urls ELSE CASE WHEN image_url='' THEN '[]'::jsonb ELSE jsonb_build_array(image_url) END END AS images FROM products WHERE active=true ORDER BY created_at DESC");res.json(r.rows)}catch(e){res.status(500).json({error:"Could not load products"})}});
app.post("/api/login",(req,res)=>{if(!process.env.ADMIN_PASSWORD)return res.status(503).json({error:"Owner login is not configured yet."});if(req.body.password!==process.env.ADMIN_PASSWORD)return res.status(401).json({error:"Incorrect password"});const token=crypto.randomBytes(32).toString("hex");sessions.add(token);res.json({token})});
app.post("/api/products",auth,async(req,res)=>{const {name,category,price,description,image_url,images}=req.body;if(!name||!category||!Number.isFinite(money(price))||money(price)<=0)return res.status(400).json({error:"Enter a product name, category and valid price."});try{const r=await pool.query("INSERT INTO products(name,category,price,description,image_url,image_urls) VALUES($1,$2,$3,$4,$5,$6::jsonb) RETURNING *",[String(name).slice(0,120),String(category).slice(0,60),money(price),String(description||"").slice(0,500),String((images&&images[0])||image_url||"").slice(0,6500000),JSON.stringify((Array.isArray(images)?images:[]).slice(0,6))]);res.status(201).json(r.rows[0])}catch(e){res.status(500).json({error:"Could not save product"})}});
app.put("/api/products/:id",auth,async(req,res)=>{const {name,category,price,description,images}=req.body;if(!name||!category||!Number.isFinite(money(price))||money(price)<=0)return res.status(400).json({error:"Enter a product name, category and valid price."});try{const imgs=Array.isArray(images)?images.slice(0,6):[];const r=await pool.query("UPDATE products SET name=$1,category=$2,price=$3,description=$4,image_url=$5,image_urls=$6::jsonb WHERE id=$7 AND active=true RETURNING *",[String(name).slice(0,120),String(category).slice(0,60),money(price),String(description||"").slice(0,500),String(imgs[0]||"").slice(0,6500000),JSON.stringify(imgs),req.params.id]);res.json(r.rows[0]||{})}catch(e){res.status(500).json({error:"Could not update product"})}});
app.post("/api/visitor",async(req,res)=>{const id=String(req.body.session_id||"").slice(0,80);if(!id)return res.status(400).json({error:"Missing session"});try{await pool.query("INSERT INTO visitor_sessions(session_id,last_seen) VALUES($1,NOW()) ON CONFLICT(session_id) DO UPDATE SET last_seen=NOW()",[id]);await pool.query("DELETE FROM visitor_sessions WHERE last_seen<NOW()-INTERVAL '1 hour'");res.json({ok:true})}catch(e){res.status(500).json({error:"Visitor tracking unavailable"})}});
app.get("/api/live",auth,async(req,res)=>{try{const r=await pool.query("SELECT COUNT(*)::int AS live_viewers FROM visitor_sessions WHERE last_seen>NOW()-INTERVAL '5 minutes'");res.json(r.rows[0])}catch(e){res.status(500).json({error:"Could not load live visitors"})}});
app.get("/api/stats",auth,async(req,res)=>{try{const r=await pool.query("SELECT COUNT(*)::int AS order_count,COALESCE(SUM(total),0)::numeric(12,2) AS order_value,COALESCE(SUM(total) FILTER (WHERE status='Paid'),0)::numeric(12,2) AS money_received,COUNT(*) FILTER (WHERE status IN ('New','Confirmed'))::int AS awaiting FROM orders");res.json(r.rows[0])}catch(e){res.status(500).json({error:"Could not load dashboard totals"})}});
app.delete("/api/products/:id",auth,async(req,res)=>{try{await pool.query("UPDATE products SET active=false WHERE id=$1",[req.params.id]);res.json({ok:true})}catch(e){res.status(500).json({error:"Could not remove product"})}});
app.get("/api/orders",auth,async(req,res)=>{try{const r=await pool.query("SELECT * FROM orders ORDER BY created_at DESC LIMIT 200");res.json(r.rows)}catch(e){res.status(500).json({error:"Could not load orders"})}});
app.patch("/api/orders/:id",auth,async(req,res)=>{const allowed=["New","Confirmed","Paid","Dispatched","Completed","Cancelled"];if(!allowed.includes(req.body.status))return res.status(400).json({error:"Invalid status"});try{const r=await pool.query("UPDATE orders SET status=$1 WHERE id=$2 RETURNING *",[req.body.status,req.params.id]);res.json(r.rows[0]||{})}catch(e){res.status(500).json({error:"Could not update order"})}});
app.post("/api/orders",async(req,res)=>{const {name,phone,address,notes,items}=req.body;if(!name||!phone||!address||!Array.isArray(items)||!items.length)return res.status(400).json({error:"Please complete your contact and delivery details."});try{const ids=items.map(x=>Number(x.id));const found=await pool.query("SELECT id,name,price FROM products WHERE active=true AND id=ANY($1::bigint[])",[ids]);if(found.rows.length!==new Set(ids).size)return res.status(400).json({error:"A product in your cart is no longer available."});const lines=found.rows.map(p=>{const requested=items.find(x=>Number(x.id)===Number(p.id));const qty=Math.max(1,Math.min(20,Number(requested.qty)||1));return {id:p.id,name:p.name,price:Number(p.price),qty}});const total=lines.reduce((s,x)=>s+x.price*x.qty,0);const r=await pool.query("INSERT INTO orders(customer_name,phone,address,notes,items,total) VALUES($1,$2,$3,$4,$5,$6) RETURNING id,created_at,status,total,customer_name,phone",[String(name).slice(0,120),String(phone).slice(0,40),String(address).slice(0,500),String(notes||"").slice(0,500),JSON.stringify(lines),total]);notifySmsNewOrder(r.rows[0],lines);res.status(201).json({id:r.rows[0].id,created_at:r.rows[0].created_at,status:r.rows[0].status,total:r.rows[0].total})}catch(e){res.status(500).json({error:"Order could not be submitted. Please try again."})}});
app.get("*",(req,res)=>res.sendFile(path.join(__dirname,"index.html")));
const port=process.env.PORT||10000;
init().then(()=>app.listen(port,"0.0.0.0",()=>console.log("NovaMall running on "+port))).catch(e=>{console.error(e);process.exit(1)});
