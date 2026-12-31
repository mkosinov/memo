import { toMyPhotoCardView } from "../to-my-photo-vm";
import { myPhotoItem } from "@/app/__tests__/fixtures/cabinet";

describe("toMyPhotoCardView (GET /my/client/photos item → «Мои фото» card view)", () => {
  it("uses the owner-scoped preview and large variant with a private badge", () => {
    const preview = "/api/v1/my/client/photos/ph-1/file/preview";
    const large = "/api/v1/my/client/photos/ph-1/file/large";
    const photo = myPhotoItem({ is_public: false, preview_url: preview, large_url: large });

    const vm = toMyPhotoCardView(photo);
    expect(vm?.url.endsWith(preview)).toBe(true);
    expect(vm?.largeUrl?.endsWith(large)).toBe(true);
    expect(vm?.isPublicLabel).toBe("Не опубликовано");
    expect(toMyPhotoCardView({
      ...photo,
      preview_url: "/api/v1/public/photos/ph-1/file/preview",
    })).toBeNull();
  });

  it("maps a public photo: url verbatim, isPublic true, label «Опубликовано»", () => {
    const vm = toMyPhotoCardView(myPhotoItem());

    expect(vm).toEqual({
      id: "ph-1",
      url: "/images/client-work-1.jpg",
      isPublic: true,
      isPublicLabel: "Опубликовано",
    });
  });

  it("maps a NON-public photo with the label «Не опубликовано»", () => {
    const vm = toMyPhotoCardView(
      myPhotoItem({ id: "ph-private", filename: "/images/cabinet-draft.jpg", is_public: false }),
    );

    expect(vm).toEqual({
      id: "ph-private",
      url: "/images/cabinet-draft.jpg",
      isPublic: false,
      isPublicLabel: "Не опубликовано",
    });
  });

  it("keeps the url allowlist of the guest gallery (the same render mechanism): a foreign scheme is dropped", () => {
    expect(toMyPhotoCardView(myPhotoItem({ filename: "javascript:alert(1)" }))).toBeNull();
  });

  it("drops an empty filename", () => {
    expect(toMyPhotoCardView(myPhotoItem({ filename: "" }))).toBeNull();
  });

  it("keeps a full http(s) url (allowlist passes external https)", () => {
    const vm = toMyPhotoCardView(
      myPhotoItem({ filename: "https://cdn.example.com/work.jpg" }),
    );

    expect(vm?.url).toBe("https://cdn.example.com/work.jpg");
  });

  // ── #517 canon, inherited via the shared allowlist (merge of #555):
  //    normalization happens BEFORE the checks in the cabinet grid too. ──
  it("rejects whitespace-smuggled schemes (GH #517 normalization)", () => {
    expect(toMyPhotoCardView(myPhotoItem({ filename: " javascript:alert(1)" }))).toBeNull();
    expect(
      toMyPhotoCardView(myPhotoItem({ filename: "ja\x00vascript:alert(1)" })),
    ).toBeNull();
  });

  it("trims outer whitespace on an otherwise-legit path (GH #517 normalization)", () => {
    const vm = toMyPhotoCardView(myPhotoItem({ filename: "  /images/cabinet-draft.jpg  " }));

    expect(vm?.url).toBe("/images/cabinet-draft.jpg");
  });
});
