import { useRoute } from "../lib/router";
import Hunts from "./find/Hunts";
import Radar from "./find/Radar";

export default function Find() {
  const { section, id } = useRoute();
  return section === "radar" ? <Radar /> : <Hunts id={id} />;
}
