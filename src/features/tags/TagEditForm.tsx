import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";

import type { useTagsPageState } from "./useTagsPageState";

type Props = Pick<ReturnType<typeof useTagsPageState>,
  "editName" | "setEditName" | "saveEdit" | "setEditingId" | "savingEdit"
  | "t"
>;

export function TagEditForm({
  editName, setEditName, saveEdit, setEditingId, savingEdit, t,
}: Props) {
  return (
    <>
      <div className="flex flex-1 flex-col gap-2">
        <Input
          value={editName}
          onChange={(event) => setEditName(event.target.value)}
          onKeyDown={(event) => {
            if (event.nativeEvent.isComposing) return;
            if (event.key === "Enter") void saveEdit();
            if (event.key === "Escape") setEditingId(null);
          }}
          autoFocus
        />
      </div>
      <div className="tags-actions">
        <Button
          size="sm"
          loading={savingEdit}
          onClick={() => void saveEdit()}
        >
          {t("common.save")}
        </Button>
        <Button
          size="sm"
          variant="ghost"
          onClick={() => setEditingId(null)}
        >
          {t("common.cancel")}
        </Button>
      </div>
    </>
  );
}
