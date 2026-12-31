"use client";

import { useState, type FormEvent } from "react";
import { useRouter } from "next/navigation";
import { MANDARAKE_AVAILABILITIES, mandarakeAvailabilityLabel, type MandarakeAvailability, type MandarakeListing } from "@/lib/mandarake-prices";
import styles from "./MandarakeListings.module.css";

function nowJst() {
  // datetime-local carries no time zone. Its value is explicitly JST here.
  return new Date(Date.now()+9*3600000).toISOString().slice(0,16);
}
function displayDate(time:string) {
  return new Date(time).toLocaleString("ja-JP",{timeZone:"Asia/Tokyo"});
}
function priceLabel(price:number) {return price.toLocaleString("ja-JP")+"円";}
type Draft = {url:string;title:string;shopName:string;price:string;condition:string;availability:MandarakeAvailability;checkedAt:string};

export function MandarakeListings({productId, productTitle, listings}:{productId:number;productTitle:string;listings:MandarakeListing[]}) {
  const router=useRouter();
  const [draft,setDraft]=useState<Draft|null>(null);
  const [editing,setEditing]=useState<number|null>(null);
  const [saving,setSaving]=useState(false);
  const [status,setStatus]=useState("");
  const [failed,setFailed]=useState(false);

  function open(listing?: MandarakeListing) {
    const latest=listing?.histories.at(-1);
    setEditing(listing?.id??null);
    setDraft({url:listing?.url??"",title:listing?.title??productTitle,shopName:listing?.shopName??"",price:latest?String(latest.price):"",condition:latest?.condition??"",availability:latest?.availability??"unknown",checkedAt:nowJst()});
    setStatus("");
  }

  async function submit(event:FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if(!draft||saving)return;
    setSaving(true);setFailed(false);setStatus("");
    try {
      const checkedAt=new Date(draft.checkedAt+":00+09:00").toISOString();
      const response=await fetch(`/api/products/${productId}/mandarake`,{
        method:"POST", headers:{"Content-Type":"application/json"},
        body:JSON.stringify({...draft,price:Number(draft.price),checkedAt}),
      });
      const result=await response.json();
      if(!response.ok||!result.saved)throw Error(result.error??"記録できませんでした。");
      setDraft(null);setEditing(null);setStatus("記録しました。");router.refresh();
    } catch(error) {
      setFailed(true);setStatus(error instanceof Error?error.message:"記録できませんでした。");
    } finally {setSaving(false);}
  }

  function update<K extends keyof Draft>(key:K,value:Draft[K]) {
    setDraft(old=>old?{...old,[key]:value}:old);
  }

  return <section className="card detail-section" id="mandarake">
    <div className={styles.heading}>
      <h2>まんだらけ</h2>
      <button type="button" disabled={saving} onClick={()=>open()}>出品を追加</button>
    </div>
    {listings.length===0&&!draft&&<p className="muted">記録なし</p>}
    {listings.map(listing=>{
      const latest=listing.histories.at(-1);
      if(!latest)return null;
      return <article key={listing.id} className={styles.listing}>
        <div className={styles.heading}>
          <strong>{listing.shopName} <span className="muted">#{listing.id}</span></strong>
          <div className={styles.actions}>
            <a className="button secondary" href={listing.url} target="_blank" rel="noreferrer">まんだらけで開く</a>
            <button type="button" disabled={saving} onClick={()=>open(listing)}>価格・状態を記録</button>
          </div>
        </div>
        <div>{listing.title}</div>
        <div>{latest.availability==="sold_out"?"前回掲載価格: ":"掲載価格: "}<strong>{priceLabel(latest.price)}</strong> ・ {latest.condition} ・ {mandarakeAvailabilityLabel(latest.availability)}</div>
        <div className="muted">確認日時: {displayDate(latest.checkedAt)}</div>
        <details>
          <summary>記録履歴（{listing.histories.length}件）</summary>
          <div className={styles.history}><table>
            <thead><tr><th>確認日時</th><th>掲載価格（税込）</th><th>状態</th><th>在庫</th></tr></thead>
            <tbody>{[...listing.histories].reverse().map(h=><tr key={h.checkedAt}><td>{displayDate(h.checkedAt)}</td><td>{h.availability==="sold_out"?"—":priceLabel(h.price)}</td><td>{h.condition}</td><td>{mandarakeAvailabilityLabel(h.availability)}</td></tr>)}</tbody>
          </table></div>
        </details>
      </article>;
    })}
    {draft&&<form className={styles.form} onSubmit={submit}>
      <h3>{editing===null?"出品の登録":`出品 #${editing} の再記録`}</h3>
      <p className="muted">紐付け先: {productTitle}。版・内容物を確認してから、税込の掲載価格を入力してください。</p>
      <div className={styles.fields}>
        <label className={styles.wide}>まんだらけ商品URL<input type="url" value={draft.url} onChange={e=>update("url",e.target.value)} required readOnly={editing!==null} disabled={saving} placeholder="https://order.mandarake.co.jp/order/detailPage/item?itemCode=..."/></label>
        <label className={styles.wide}>出品名<input value={draft.title} onChange={e=>update("title",e.target.value)} required maxLength={500} readOnly={editing!==null} disabled={saving}/></label>
        <label>店舗<input value={draft.shopName} onChange={e=>update("shopName",e.target.value)} required maxLength={500} readOnly={editing!==null} disabled={saving}/></label>
        <label>掲載価格（税込・円）<input type="number" min="1" max="10000000" step="1" value={draft.price} onChange={e=>update("price",e.target.value)} required disabled={saving}/></label>
        <label className={styles.wide}>状態<input value={draft.condition} onChange={e=>update("condition",e.target.value)} maxLength={500} required disabled={saving}/></label>
        <label>在庫<select value={draft.availability} onChange={e=>update("availability",e.target.value as MandarakeAvailability)} disabled={saving}>
          {MANDARAKE_AVAILABILITIES.map(a=><option key={a} value={a}>{mandarakeAvailabilityLabel(a)}</option>)}
        </select></label>
        <label>確認日時（JST）<input type="datetime-local" value={draft.checkedAt} onChange={e=>update("checkedAt",e.target.value)} required disabled={saving}/></label>
      </div>
      <div className={styles.actions}>
        <button type="submit" disabled={saving}>{saving?"記録中…":"記録する"}</button>
        <button type="button" className="secondary" disabled={saving} onClick={()=>{setDraft(null);setEditing(null);setStatus("");}}>キャンセル</button>
      </div>
    </form>}
    {status&&<p role={failed?"alert":"status"} className={failed?styles.error:"muted"}>{status}</p>}
  </section>;
}
