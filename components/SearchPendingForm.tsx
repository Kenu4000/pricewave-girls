"use client";

import { useRouter } from "next/navigation";
import { createContext, useContext, useTransition, type FormEvent, type ReactNode } from "react";
import { buildSearchPath } from "@/lib/search-form-navigation";

const PendingContext = createContext(false);

export function SearchPendingForm({action,className,children}:{action:string;className?:string;children:ReactNode}) {
  const router=useRouter();
  const [pending,startTransition]=useTransition();

  function submit(event:FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if(pending)return;
    // Preserve the original GET form's names, values, and URL encoding.
    const target=buildSearchPath(action,new FormData(event.currentTarget),window.location.href);
    const current=window.location.pathname+window.location.search;
    startTransition(()=>{
      if(target===current)router.refresh();
      else router.push(target);
    });
  }

  return <PendingContext.Provider value={pending}>
    <form action={action} method="get" className={className} onSubmit={submit} data-search-pending={pending?"true":"false"}>
      {children}
      <div className="search-pending-status" role="status" aria-live="polite" aria-atomic="true" hidden={!pending}>
        <span className="search-pending-spinner" aria-hidden="true" />
        <span><strong>検索中…</strong> データベースを照合しています</span>
      </div>
    </form>
  </PendingContext.Provider>;
}

export function SearchSubmitButton({className,children}:{className?:string;children:ReactNode}) {
  const pending=useContext(PendingContext);
  return <button className={className} type="submit" disabled={pending} aria-busy={pending}>
    {pending?"検索中…":children}
  </button>;
}
