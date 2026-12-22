import { Radio } from "lucide-react";
import { useSocial } from "./social";
import "../styles/social.css";

/** "Ведёт: Лиза" next to the track while in a listen-together room, on every screen. */
export function RoomChip() {
  const room = useSocial((s) => s.room);
  if (!room) return null;
  const who = room.host ? `Ведёте вы: ${room.hostName}` : `Ведёт: ${room.hostName || "…"}`;
  const note = room.host ? "" : !room.hostOnline ? " · не в сети" : room.held ? " · у вас пауза" : "";
  return (
    <span className="room-chip" title={`Комната ${room.code}`}>
      <Radio size={11} aria-hidden />
      <span>
        {who}
        {note}
      </span>
    </span>
  );
}
