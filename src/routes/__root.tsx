import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  Outlet,
  Link,
  createRootRouteWithContext,
  useRouter,
  useRouterState,
  HeadContent,
  Scripts,
  type ErrorComponentProps,
} from "@tanstack/react-router";
import { useEffect, type ReactNode } from "react";

import appCss from "../styles.css?url";
import { reportLovableError } from "../lib/lovable-error-reporting";
import "@fontsource/figtree/400.css";
import "@fontsource/figtree/500.css";
import "@fontsource/figtree/600.css";
import "@fontsource/figtree/700.css";
import "@fontsource/outfit/600.css";
import "@fontsource/outfit/700.css";
import "@fontsource/outfit/800.css";
import { Toaster } from "@/components/ui/sonner";
import { Header } from "@/components/layout/Header";
import { Footer } from "@/components/layout/Footer";
import { ChatWidget } from "@/components/chat/ChatWidget";
import { DeliveryNotification } from "@/components/product/DeliveryNotification";
import { supabase } from "@/integrations/supabase/client";
import { useSellingMode } from "@/lib/digital";
import { storeAvailability } from "@/lib/store-availability";
import { Marketplace } from "@/components/digital/Marketplace";
import { ThemeToggle } from "@/components/layout/ThemeToggle";
import { useAuth, useIsAdmin } from "@/lib/auth-store";
import { toast } from "sonner";

function NotFoundComponent() {
  return (
    <div className="flex min-h-screen items-center justify-center bg-background px-4 py-12">
      <div className="max-w-md w-full text-center">
        <h1 className="text-7xl font-bold text-foreground">404</h1>
        <h2 className="mt-4 text-xl font-semibold text-foreground">Page not found</h2>
        <p className="mt-2 text-sm text-muted-foreground">
          The page you're looking for doesn't exist or has been moved.
        </p>
        <form
          onSubmit={(e) => {
            e.preventDefault();
            const q = (e.currentTarget as HTMLFormElement).elements.namedItem(
              "q",
            ) as HTMLInputElement;
            if (q?.value) window.location.href = `/products?q=${encodeURIComponent(q.value)}`;
          }}
          className="mt-6 flex gap-2"
        >
          <label htmlFor="404-search" className="sr-only">
            Search products
          </label>
          <input
            id="404-search"
            name="q"
            placeholder="Search products…"
            className="flex-1 rounded-full border border-input bg-background px-4 py-2.5 text-sm outline-none focus-visible:ring-1 focus-visible:ring-ring"
          />
          <button
            type="submit"
            className="rounded-full bg-primary px-5 py-2.5 text-sm font-medium text-primary-foreground hover:bg-primary/90 focus-visible:ring-2 focus-visible:ring-ring"
          >
            Search
          </button>
        </form>
        <div className="mt-4 flex flex-wrap justify-center gap-2">
          <Link
            to="/"
            className="inline-flex items-center justify-center rounded-full bg-primary px-5 py-2.5 text-sm font-medium text-primary-foreground hover:bg-primary/90 focus-visible:ring-2 focus-visible:ring-ring"
          >
            Home
          </Link>
          <Link
            to="/products"
            className="inline-flex items-center justify-center rounded-full border border-input bg-background px-5 py-2.5 text-sm font-medium hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring"
          >
            Back to shop
          </Link>
          <Link
            to="/contact"
            className="inline-flex items-center justify-center rounded-full border border-input bg-background px-5 py-2.5 text-sm font-medium hover:bg-accent"
          >
            Contact support
          </Link>
        </div>
      </div>
    </div>
  );
}

function ErrorComponent({ error, reset }: ErrorComponentProps) {
  console.error(error);
  const router = useRouter();
  useEffect(() => {
    reportLovableError(error, { boundary: "tanstack_root_error_component" });
  }, [error]);

  const errorMessage =
    error instanceof Error
      ? error.message
      : typeof error === "string"
        ? error
        : "Something went wrong on our end. You can try refreshing or head back home.";

  return (
    <div className="flex min-h-screen items-center justify-center bg-background px-4">
      <div className="max-w-md text-center">
        <h1 className="text-xl font-semibold tracking-tight text-foreground">
          This page didn't load
        </h1>
        <p className="mt-2 text-sm text-muted-foreground break-words">{errorMessage}</p>
        <div className="mt-6 flex flex-wrap justify-center gap-2">
          <button
            onClick={() => {
              router.invalidate();
              reset();
            }}
            className="inline-flex items-center justify-center rounded-md bg-primary px-4 py-2 text-sm font-medium text-primary-foreground transition-colors hover:bg-primary/90"
          >
            Try again
          </button>
          <a
            href="/"
            className="inline-flex items-center justify-center rounded-md border border-input bg-background px-4 py-2 text-sm font-medium text-foreground transition-colors hover:bg-accent"
          >
            Go home
          </a>
        </div>
      </div>
    </div>
  );
}

export const Route = createRootRouteWithContext<{ queryClient: QueryClient }>()({
  head: () => ({
    meta: [
      { charSet: "utf-8" },
      { name: "viewport", content: "width=device-width, initial-scale=1" },
      { title: "Gullylabs — Shop physical and digital products" },
      {
        name: "description",
        content: "Explore available physical products and digital resources.",
      },
      { name: "author", content: "Gullylabs" },
      { property: "og:title", content: "Gullylabs" },
      {
        property: "og:description",
        content: "Shop the available product catalogue.",
      },
      { property: "og:type", content: "website" },
      { name: "twitter:card", content: "summary" },
    ],
    links: [
      {
        rel: "stylesheet",
        href: appCss,
      },
    ],
  }),
  shellComponent: RootShell,
  component: RootComponent,
  notFoundComponent: NotFoundComponent,
  errorComponent: ErrorComponent,
});

function RootShell({ children }: { children: ReactNode }) {
  return (
    <html lang="en" suppressHydrationWarning>
      <head>
        <script
          dangerouslySetInnerHTML={{
            __html: `(function(){try{var t=localStorage.getItem('theme');if(t==='dark'||(!t&&matchMedia('(prefers-color-scheme: dark)').matches)){document.documentElement.classList.add('dark')}}catch(e){}})();`,
          }}
        />
        <HeadContent />
      </head>
      <body>
        {children}
        <Scripts />
      </body>
    </html>
  );
}

function RootComponent() {
  const { queryClient } = Route.useRouteContext();
  const router = useRouter();

  useEffect(() => {
    try {
      const { data: sub } = supabase.auth.onAuthStateChange((event) => {
        if (event !== "SIGNED_IN" && event !== "SIGNED_OUT" && event !== "USER_UPDATED") return;
        window.setTimeout(() => {
          if (event === "SIGNED_OUT") queryClient.clear();
          void router.invalidate();
          void queryClient.invalidateQueries();
        }, 0);
      });
      return () => {
        sub?.subscription?.unsubscribe();
      };
    } catch (e) {
      console.warn("Auth subscription setup skipped:", e);
    }
  }, [router, queryClient]);

  return (
    <QueryClientProvider client={queryClient}>
      <ModeLayout />
      <Toaster position="top-center" richColors />
    </QueryClientProvider>
  );
}

function ModeLayout() {
  const mode = useSellingMode();
  const { user } = useAuth();
  const { data: isAdmin } = useIsAdmin(user);
  const path = useRouterState({ select: (state) => state.location.pathname });
  const availability = storeAvailability(mode.data, mode.isError);
  const digitalOnly = availability.digitalOnly;
  const checkoutPaused = !availability.ready && (path === "/checkout" || path === "/digital");
  const physicalRoute =
    ["/", "/products", "/cart", "/checkout", "/shipping"].includes(path) ||
    path.startsWith("/products/");
  return (
    <div className="flex min-h-screen flex-col bg-background">
      {digitalOnly ? (
        <header className="border-b">
          <nav className="mx-auto flex max-w-7xl flex-wrap items-center gap-4 px-5 py-4">
            <Link to="/" className="mr-auto font-display text-xl font-bold">
              Gully<span className="text-brand">labs</span> Digital
            </Link>
            <Link to="/digital">Explore</Link>
            <Link to="/account" hash="downloads">
              Account & downloads
            </Link>
            {isAdmin && <Link to="/admin">Admin</Link>}
            {user ? (
              <button
                className="text-sm text-brand"
                onClick={async () => {
                  const { error } = await supabase.auth.signOut();
                  if (error) toast.error(error.message);
                  else window.location.assign("/");
                }}
              >
                Sign out
              </button>
            ) : (
              <Link to="/auth">Sign in</Link>
            )}
            <ThemeToggle />
          </nav>
        </header>
      ) : (
        <Header />
      )}
      {availability.hybrid && (
        <div className="border-b px-5 py-2 text-center text-sm">
          <Link to="/products">Physical shop</Link>
          {" · "}
          <Link to="/digital" className="font-medium text-brand">
            Digital shop
          </Link>
          {" · "}
          <Link to="/account">My account</Link>
        </div>
      )}
      {!availability.ready && (
        <div role="status" className="border-b bg-brand-soft px-5 py-3 text-center text-sm">
          Store setup is incomplete. Browse products or manage your account; new sales are paused.
          <button className="ml-2 underline" onClick={() => void mode.refetch()}>
            Retry configuration
          </button>
        </div>
      )}
      <main className="flex-1">
        {checkoutPaused ? (
          <section className="premium-surface mx-auto my-8 max-w-xl space-y-4 p-8">
            <h1 className="font-display text-2xl">Checkout unavailable</h1>
            <p>New purchases are paused until the store configuration is ready.</p>
            <Link to="/account" className="underline">
              View existing orders
            </Link>
          </section>
        ) : digitalOnly && physicalRoute ? (
          <Marketplace />
        ) : (
          <Outlet />
        )}
      </main>
      {digitalOnly ? (
        <footer className="border-t p-6 text-center text-sm text-muted-foreground">
          <Link to="/contact">Support</Link>
          {" · "}
          <Link to="/account">Order history & downloads</Link>
        </footer>
      ) : (
        <Footer />
      )}
      <ChatWidget />
      <DeliveryNotification />
    </div>
  );
}
