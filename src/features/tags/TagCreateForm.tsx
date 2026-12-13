import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";

import type { useTagsPageState } from "./useTagsPageState";

type Props = Pick<ReturnType<typeof useTagsPageState>,
  "t" | "newName" | "creating" | "setNewName" | "create" | "setShowCreate"
  | "createButton"
>;

export function TagCreateForm({
  t, newName, creating, setNewName, create, setShowCreate, createButton,
}: Props) {
  return (
    <div className="tags-create" id="tag-create">
      <Input autoFocus aria-label={t("tags.name")} value={newName} disabled={creating}
        onChange={event => setNewName(event.target.value)}
        onKeyDown={event => {
          if (event.nativeEvent.isComposing) return;
          if (event.key === "Enter") void create();
          if (event.key === "Escape") { setShowCreate(false); createButton.current?.focus(); }
        }}
        placeholder={t("tags.namePlaceholder")}
      />
      <Button loading={creating} disabled={!newName.trim()} onClick={() => void create()}>{t("tags.createAction")}</Button>
      <Button variant="ghost" onClick={() => { setShowCreate(false); createButton.current?.focus(); }}>{t("common.cancel")}</Button>
    </div>
  );
}
