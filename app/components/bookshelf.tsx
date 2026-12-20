import { useLayoutEffect, useRef, useState } from "react";
import type { Book } from "../data/books";
import "./bookshelf.css";

function Jacket({ book }: { book: Book }) {
  const src = book.cover || (book.isbn13 &&
    `https://covers.openlibrary.org/b/isbn/${book.isbn13}-M.jpg?default=false`);
  return (
    <span className="jacket" aria-hidden="true">
      <span>{book.title}</span>
      <small>{book.author}</small>
      {src && (
        <img
          src={src}
          alt=""
          onLoad={({ currentTarget }) => {
            if (currentTarget.naturalWidth > 1) currentTarget.style.opacity = "1";
          }}
        />
      )}
    </span>
  );
}

export function Bookshelf({ books }: { books: Book[] }) {
  const reader = useRef<HTMLDialogElement>(null);
  const spread = useRef<HTMLElement>(null);
  const origin = useRef<DOMRect | null>(null);
  const [selected, select] = useState<number | null>(null);
  const book = selected === null ? null : books[selected];

  useLayoutEffect(() => {
    const dialog = reader.current;
    const pages = spread.current;
    const rect = origin.current;
    if (!dialog || !book || !rect || !pages) return;

    dialog.showModal();
    // The closed jacket occupies the right half of the spread.
    const bounds = dialog.getBoundingClientRect();
    const x = rect.left + rect.width / 2 - (bounds.left + pages.offsetLeft + pages.offsetWidth * .75);
    const y = rect.top + rect.height / 2 - (bounds.top + pages.offsetTop + pages.offsetHeight / 2);
    const scale = 2 * rect.width / pages.offsetWidth;
    pages.style.setProperty("--pickup", `translate(${x}px, ${y}px) scale(${scale})`);
  }, [book]);

  return (
    <div className="bookcase">
      <div className="bookcase-frame">
        <div className="bookcase-rows">
          {books.map((item, index) => (
            <button
              key={item.title + item.author}
              className="shelved-book"
              aria-label={`Open ${item.title} by ${item.author}`}
              aria-haspopup="dialog"
              onClick={(event) => {
                origin.current = event.currentTarget.getBoundingClientRect();
                select(index);
              }}
            >
              <Jacket book={item} />
            </button>
          ))}
        </div>
      </div>
      <dialog
        ref={reader}
        className="book-reader"
        aria-labelledby="reading-title"
        onClose={() => select(null)}
        onClick={(event) => {
          if (event.target === event.currentTarget) reader.current?.close();
        }}
      >
        <button className="reader-close" aria-label="Close book" onClick={() => reader.current?.close()}>×</button>
        {book && (
          <article ref={spread} className="book-spread">
            <div className="book-page">
              <h3 id="reading-title">{book.title}</h3>
              <p>{book.author}</p>
              <small>{book.genres.join(" · ")}</small>
            </div>
            <div className="book-page">
              {book.favorite && <small>★ Favourite</small>}
              <p>{book.note}</p>
            </div>
            <div className="turning-cover"><Jacket book={book} /></div>
          </article>
        )}
      </dialog>
    </div>
  );
}
