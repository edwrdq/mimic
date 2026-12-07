"use client";

export default function LogoutButton() {
  return (
    <button
      className="link-button"
      onClick={async () => {
        await fetch("/api/session", { method: "DELETE" });
        window.location.href = "/login";
      }}
    >
      Log out
    </button>
  );
}
