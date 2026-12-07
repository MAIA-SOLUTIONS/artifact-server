import {useEffect, useState} from "react";

import { api, type InstallationMember } from "@/api/client";
import { ErrorPanel, PageHeader, StatePanel, StatusBadge } from "@/components/product";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { NativeSelect, NativeSelectOption } from "@/components/ui/native-select";
import { formatTimestamp } from "@/lib/presentation";

type MemberRole = "administrator" | "guest" | "member";

/** Administrator-only installation member lifecycle surface. */
export function MembersScreen({viewerId}: {viewerId: string}) {
  const [members, setMembers] = useState<readonly InstallationMember[]>([]);
  const [error, setError] = useState<Error | null>(null);
  const [loading, setLoading] = useState(true);
  const [pending, setPending] = useState(false);
  const [displayName, setDisplayName] = useState("");
  const [email, setEmail] = useState("");
  const [role, setRole] = useState<MemberRole>("guest");
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editedName, setEditedName] = useState("");

  const load = async () => {
    setLoading(true);
    setError(null);
    try {
      setMembers(await api.members());
    } catch (caught) {
      setError(caught instanceof Error ? caught : new Error("Member list failed."));
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void load();
  }, []);

  const admit = async () => {
    setPending(true);
    setError(null);
    try {
      await api.admitMember(displayName, email, role);
      setDisplayName("");
      setEmail("");
      setRole("guest");
      await load();
    } catch (caught) {
      setError(caught instanceof Error ? caught : new Error("Adding the person failed."));
    } finally {
      setPending(false);
    }
  };

  const deactivate = async (memberId: string) => {
    setPending(true);
    setError(null);
    try {
      await api.deactivateMember(memberId);
      await load();
    } catch (caught) {
      setError(caught instanceof Error ? caught : new Error("Removing the person failed."));
    } finally {
      setPending(false);
    }
  };

  const activate = async (memberId: string) => {
    setPending(true);
    setError(null);
    try {
      await api.activateMember(memberId);
      await load();
    } catch (caught) {
      setError(caught instanceof Error ? caught : new Error("Member activation failed."));
    } finally {
      setPending(false);
    }
  };

  const rename = async (memberId: string, name: string) => {
    setPending(true);
    setError(null);
    try {
      await api.updateMemberDisplayName(memberId, name.trim());
      setEditingId(null);
      await load();
    } catch (caught) {
      setError(caught instanceof Error ? caught : new Error("Member rename failed."));
    } finally {
      setPending(false);
    }
  };

  const changeRole = async (memberId: string, nextRole: MemberRole) => {
    setPending(true);
    setError(null);
    try {
      await api.setMemberRole(memberId, nextRole);
      await load();
    } catch (caught) {
      setError(caught instanceof Error ? caught : new Error("Role change failed."));
    } finally {
      setPending(false);
    }
  };

  const activeAdministrators = members.filter(
    (member) => member.status === "active" && member.role === "administrator",
  ).length;

  return (
    <div className="flex flex-col gap-8">
      <PageHeader
        actions={(
          <Dialog>
            <DialogTrigger render={<Button type="button" />}>Add person</DialogTrigger>
            <DialogContent>
              <DialogHeader>
                <DialogTitle>Add person</DialogTitle>
                <DialogDescription>
                  An owner sees and manages every page. A guest sees only the pages shared with
                  their email.
                </DialogDescription>
              </DialogHeader>
              <div className="grid gap-4">
                <div className="grid gap-2">
                  <Label htmlFor="member-name">Display name</Label>
                  <Input
                    id="member-name"
                    maxLength={200}
                    onChange={(event) => setDisplayName(event.currentTarget.value)}
                    value={displayName}
                  />
                </div>
                <div className="grid gap-2">
                  <Label htmlFor="member-email">Email</Label>
                  <Input
                    id="member-email"
                    maxLength={320}
                    onChange={(event) => setEmail(event.currentTarget.value)}
                    type="email"
                    value={email}
                  />
                </div>
                <div className="grid gap-2">
                  <Label htmlFor="member-role">Role</Label>
                  <NativeSelect
                    className="w-full"
                    id="member-role"
                    onChange={(event) => {
                      setRole(event.currentTarget.value === "administrator"
                        ? "administrator"
                        : "guest");
                    }}
                    value={role}
                  >
                    <NativeSelectOption value="guest">Guest</NativeSelectOption>
                    <NativeSelectOption value="administrator">Owner</NativeSelectOption>
                  </NativeSelect>
                </div>
              </div>
              <DialogFooter>
                <Button
                  disabled={pending || displayName.trim() === "" || email.trim() === ""}
                  onClick={() => void admit()}
                  type="button"
                >
                  {pending ? "Adding…" : "Add person"}
                </Button>
              </DialogFooter>
            </DialogContent>
          </Dialog>
        )}
        description="Owners see and manage every page and these settings. Guests see only the pages shared with their email, at the permission given."
        eyebrow="Administration"
        title="People"
      />

      {error === null ? null : <ErrorPanel error={error} onRetry={() => void load()} />}
      {loading && members.length === 0
        ? (
          <StatePanel
            description="Loading people."
            title="Loading people"
          />
        )
        : (
          <div className="overflow-x-auto border">
            <table className="w-full min-w-3xl text-left text-sm">
              <thead className="border-b bg-muted/50 text-xs tracking-widest text-muted-foreground uppercase">
                <tr>
                  <th className="px-4 py-3 font-semibold">Person</th>
                  <th className="px-4 py-3 font-semibold">Role</th>
                  <th className="px-4 py-3 font-semibold">Pages</th>
                  <th className="px-4 py-3 font-semibold">Status</th>
                  <th className="px-4 py-3 font-semibold">Added</th>
                  <th className="px-4 py-3 text-right font-semibold">Actions</th>
                </tr>
              </thead>
              <tbody>
                {members.map((member) => {
                  const isSelf = member.id === viewerId;
                  const isLastActiveAdministrator = member.role === "administrator"
                    && member.status === "active"
                    && activeAdministrators <= 1;
                  return (
                    <tr className="border-b last:border-b-0" key={member.id}>
                      <td className="px-4 py-4">
                        {editingId === member.id
                          ? (
                            <div className="flex items-center gap-2">
                              <Input
                                maxLength={200}
                                onChange={(event) => setEditedName(event.currentTarget.value)}
                                value={editedName}
                              />
                              <Button
                                disabled={pending || editedName.trim() === ""}
                                onClick={() => void rename(member.id, editedName)}
                                size="xs"
                                type="button"
                              >
                                Save
                              </Button>
                              <Button
                                onClick={() => setEditingId(null)}
                                size="xs"
                                type="button"
                                variant="ghost"
                              >
                                Cancel
                              </Button>
                            </div>
                          )
                          : (
                            <div className="flex items-center gap-2">
                              <p className="font-heading font-semibold">{member.displayName}</p>
                              {member.status === "active"
                                ? (
                                  <Button
                                    onClick={() => {
                                      setEditingId(member.id);
                                      setEditedName(member.displayName);
                                    }}
                                    size="xs"
                                    type="button"
                                    variant="ghost"
                                  >
                                    Rename
                                  </Button>
                                )
                                : null}
                            </div>
                          )}
                        <p className="mt-1 text-xs text-muted-foreground">{member.email}</p>
                      </td>
                      <td className="px-4 py-4">
                        {member.status === "active" && !isSelf
                          ? (
                            <NativeSelect
                              aria-label={`Role of ${member.displayName}`}
                              className="w-40"
                              disabled={pending || isLastActiveAdministrator}
                              onChange={(event) => void changeRole(
                                member.id,
                                event.currentTarget.value === "administrator"
                                  ? "administrator"
                                  : event.currentTarget.value === "guest"
                                  ? "guest"
                                  : "member",
                              )}
                              value={member.role}
                            >
                              <NativeSelectOption value="administrator">Owner</NativeSelectOption>
                              <NativeSelectOption value="guest">Guest</NativeSelectOption>
                              {member.role === "member"
                                ? (
                                  <NativeSelectOption value="member">
                                    Member (legacy)
                                  </NativeSelectOption>
                                )
                                : null}
                            </NativeSelect>
                          )
                          : <span>{roleLabel(member.role)}</span>}
                        {isSelf
                          ? (
                            <p className="mt-1 text-xs text-muted-foreground">
                              Your own role cannot change here.
                            </p>
                          )
                          : null}
                        {isLastActiveAdministrator && !isSelf
                          ? (
                            <p className="mt-1 text-xs text-muted-foreground">
                              The installation keeps one active owner.
                            </p>
                          )
                          : null}
                      </td>
                      <td className="px-4 py-4 whitespace-nowrap text-muted-foreground">
                        {member.role === "guest"
                          ? sharedPagesLabel(member.sharedArtifactCount ?? 0)
                          : "Every page"}
                      </td>
                      <td className="px-4 py-4">
                        <StatusBadge tone={member.status === "active" ? "primary" : "neutral"}>
                          {member.status}
                        </StatusBadge>
                      </td>
                      <td className="px-4 py-4 whitespace-nowrap text-muted-foreground">
                        {formatTimestamp(member.createdAt)}
                      </td>
                      <td className="px-4 py-4 text-right">
                        {member.status === "inactive"
                          ? (
                            <Button
                              disabled={pending}
                              onClick={() => void activate(member.id)}
                              size="xs"
                              type="button"
                            >
                              {pending ? "Activating…" : "Activate"}
                            </Button>
                          )
                          : (
                            <Dialog>
                              <DialogTrigger
                                render={<Button size="xs" type="button" variant="ghost" />}
                              >
                                Remove
                              </DialogTrigger>
                              <DialogContent>
                                <DialogHeader>
                                  <DialogTitle>Remove person</DialogTitle>
                                  <DialogDescription>
                                    {member.displayName} loses access at once, including pages already
                                    open in a browser. Artifact records and attribution remain unchanged,
                                    and the person can be added back later.
                                  </DialogDescription>
                                </DialogHeader>
                                <DialogFooter>
                                  <Button
                                    disabled={pending}
                                    onClick={() => void deactivate(member.id)}
                                    type="button"
                                    variant="destructive"
                                  >
                                    {pending ? "Removing…" : "Remove person"}
                                  </Button>
                                </DialogFooter>
                              </DialogContent>
                            </Dialog>
                          )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
    </div>
  );
}

function roleLabel(role: MemberRole): string {
  return role === "administrator" ? "Owner" : role === "guest" ? "Guest" : "Member (legacy)";
}

function sharedPagesLabel(count: number): string {
  return count === 1 ? "1 page shared" : `${count} pages shared`;
}
