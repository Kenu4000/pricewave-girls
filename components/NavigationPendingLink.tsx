"use client";

import NextLink from "next/link";
import { useRouter } from "next/navigation";
import { createContext, useCallback, useContext, useTransition, type ComponentProps, type ReactNode } from "react";
import { NavigationLoadingNotice } from "@/components/NavigationLoadingNotice";

type Navigate = (href:string, options:{replace?:boolean;scroll?:boolean})=>void;
const NavigationContext = createContext<Navigate|null>(null);

// Own the navigation transition in the persistent root layout, not in the
// clicked card (which may be unmounted by a live update while loading).
export function NavigationPendingProvider({children}:{children:ReactNode}) {
  const router=useRouter();
  const [pending,startTransition]=useTransition();
  const navigate=useCallback<Navigate>((href,{replace,scroll})=>{
    startTransition(()=>{
      if(replace)router.replace(href,{scroll});
      else router.push(href,{scroll});
    });
  },[router]);

  return (
    <NavigationContext.Provider value={navigate}>
      {children}
      <NavigationLoadingNotice active={pending} />
    </NavigationContext.Provider>
  );
}

type Props = Omit<ComponentProps<typeof NextLink>,"href"|"onNavigate"> & {href:string};
export default function NavigationPendingLink({href,replace,scroll,...props}:Props) {
  const navigate=useContext(NavigationContext);
  return (
    <NextLink
      {...props}
      href={href}
      replace={replace}
      scroll={scroll}
      onNavigate={(event)=>{
        if(!navigate)return;
        // Next Link calls onNavigate only for same-tab internal navigation;
        // Ctrl/Command-click, target=_blank, and external URLs retain their
        // normal behavior without a false loading notice.
        event.preventDefault();
        navigate(href,{replace,scroll});
      }}
    />
  );
}
