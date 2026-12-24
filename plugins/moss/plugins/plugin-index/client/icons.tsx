import { iconComponent, MossBrandMark } from "@waifucave/moss-plugin-sdk/ui";

export const IconMore = iconComponent("more", 16, "cl-plugin-index-icon");
export const IconSort = iconComponent("filter-lines", 16, "cl-plugin-index-icon");
export const IconArrow = iconComponent("arrow-right", 14, "cl-plugin-index-icon");
export const IconSearch = iconComponent("search", 16, "cl-plugin-index-icon");
export const IconBack = iconComponent("chevron-left", 14, "cl-plugin-index-icon");
export const IconPlugin = iconComponent("plugin", 20, "cl-plugin-index-icon");

export const MossMark = ({ size = 20 }: { size?: number }) => (
  <MossBrandMark className="cl-plugin-index-icon cl-plugin-index__mark" size={size} />
);
