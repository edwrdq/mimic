import { getSettings } from "@/lib/settings";
import { listUploadTokens } from "@/lib/tokens";
import SettingsForm from "./SettingsForm";
import Tokens from "./Tokens";

export const dynamic = "force-dynamic";

export default function SettingsPage() {
  return (
    <main>
      <h1>Settings</h1>
      <SettingsForm initial={getSettings()} />
      <Tokens initial={listUploadTokens()} />
    </main>
  );
}
