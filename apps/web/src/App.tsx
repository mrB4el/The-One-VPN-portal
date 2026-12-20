import { useEffect, useState } from "react";
import {
  ApiClientError,
  clearCsrfToken,
  getMe,
  logout,
  setCsrfToken,
  type MeUser,
} from "./api";
import { Shell, useUI } from "./ui";
import { defaultBrand, loadBrand } from "./branding";
import { LoginPage } from "./pages/Login";
import { MePage } from "./pages/Me";
import { AdminPage } from "./pages/Admin";
import { ConfirmPage } from "./features/Identities";

const route = () => location.hash.slice(2);
function Notice({
  failure,
  leaving,
  retry,
}: {
  failure?: unknown;
  leaving: boolean;
  retry: () => void;
}) {
  const { t, error } = useUI();
  return (
    <main className="narrow">
      {failure ? (
        <>
          <p role="alert" className="error-text">
            {leaving ? t("logoutFailed") + ": " : ""}
            {error(failure)}
          </p>
          <button className="btn" onClick={retry}>
            {t("retry")}
          </button>
        </>
      ) : (
        <p role="status">{t("loading")}</p>
      )}
    </main>
  );
}
export default function App() {
  const [brand, setBrand] = useState(defaultBrand);
  const [page, setPage] = useState(route);
  const [user, setUser] = useState<MeUser | null>();
  const [failure, fail] = useState<unknown>();
  const [revision, retry] = useState(0);
  const [changed, markChanged] = useState(false);
  useEffect(() => {
    void loadBrand().then(setBrand, () => setBrand(defaultBrand));
  }, []);
  useEffect(() => {
    let live = true;
    function expire() {
      live = false;
      clearCsrfToken();
      setUser(null);
      fail(undefined);
    }
    function navigate() {
      setPage(route());
    }
    function restore(event: PageTransitionEvent) {
      if (event.persisted) location.reload();
    }
    window.addEventListener("pageshow", restore);
    window.addEventListener("hashchange", navigate);
    window.addEventListener("portal:expired", expire);
    fail(undefined);
    getMe()
      .then((me) => {
        if (!live) return;
        if (!me?.user || !me.csrfToken) throw new Error();
        setCsrfToken(me.csrfToken);
        setUser(me.user);
      })
      .catch((e) => {
        if (live) fail(e);
      });
    return () => {
      live = false;
      window.removeEventListener("pageshow", restore);
      window.removeEventListener("hashchange", navigate);
      window.removeEventListener("portal:expired", expire);
    };
  }, [revision]);
  function clear() {
    clearCsrfToken();
    setUser(null);
    fail(undefined);
    location.hash = "/login";
  }
  async function signOut() {
    try {
      await logout();
      clear();
    } catch (e) {
      if (!(e instanceof ApiClientError && e.httpStatus === 401)) fail(e);
    }
  }
  const isAdmin =
    page === "admin" && user && ["OPERATOR", "ADMIN"].includes(user.role);
  const area = !user ? "login" : isAdmin ? "admin" : "user";
  return (
    <Shell
      brand={brand}
      area={area}
      key={user?.id ?? "public"}
      user={user ?? undefined}
      signOut={signOut}
    >
      {failure || user === undefined ? (
        <Notice
          failure={failure}
          leaving={!!user}
          retry={() => (user ? void signOut() : retry((v) => v + 1))}
        />
      ) : !user ? (
        <LoginPage changed={changed} />
      ) : isAdmin ? (
        <AdminPage manage={user.role === "ADMIN"} onSignOut={signOut} />
      ) : page === "confirm" && user.role === "USER" ? (
        <ConfirmPage
          user={user}
          done={() => {
            markChanged(true);
            clear();
          }}
        />
      ) : (
        <MePage user={user} />
      )}
    </Shell>
  );
}
