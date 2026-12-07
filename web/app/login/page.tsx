import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { SESSION_COOKIE, isValidSession, setupNeeded } from "@/lib/auth";
import LoginForm from "./LoginForm";

export const dynamic = "force-dynamic";

export default async function LoginPage() {
  if (isValidSession((await cookies()).get(SESSION_COOKIE)?.value)) redirect("/");
  return <LoginForm setup={setupNeeded()} />;
}
