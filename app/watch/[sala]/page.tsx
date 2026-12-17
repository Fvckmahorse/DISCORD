import { notFound } from "next/navigation";
import WatchRoom from "./WatchRoom";

export default function Page({ params }: { params: { sala: string } }) {
  const sala = (params.sala || "").toLowerCase();
  if (!/^[a-z0-9]{4,12}$/.test(sala)) notFound();
  return <WatchRoom sala={sala} />;
}
