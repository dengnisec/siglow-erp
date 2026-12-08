import os
import shutil

from django.core.management.base import BaseCommand

from catalog.models import Product
from catalog.product_images import UnsupportedProductImage, product_image_cache_dir, product_image_record


class Command(BaseCommand):
    help = "Copy PANDA product master images into the ERP local media cache."

    def add_arguments(self, parser):
        parser.add_argument("--force", action="store_true", help="Replace cache files that already exist.")

    def handle(self, *args, **options):
        cache_directory = product_image_cache_dir()
        cache_directory.mkdir(parents=True, exist_ok=True)
        force = options["force"]
        totals = {
            "products": 0,
            "copied": 0,
            "cached": 0,
            "no_asset": 0,
            "missing_source": 0,
            "unsupported": 0,
            "errors": 0,
            "bytes": 0,
        }

        products = Product.objects.filter(source_system="panda").exclude(source_id="").only(
            "source_id", "source_reference"
        )
        for product in products.iterator(chunk_size=250):
            totals["products"] += 1
            try:
                image = product_image_record(product.source_id)
            except UnsupportedProductImage as exc:
                totals["unsupported"] += 1
                self.stderr.write(f"Unsupported image for {product.source_reference}: {exc}")
                continue
            if image is None:
                totals["no_asset"] += 1
                continue

            source = image["source_path"]
            destination = image["cache_path"]
            if destination.is_file() and not force:
                totals["cached"] += 1
                continue
            if not source.is_file():
                totals["missing_source"] += 1
                continue

            temporary = destination.with_name(f".{destination.name}.{os.getpid()}.tmp")
            try:
                shutil.copyfile(source, temporary)
                if temporary.stat().st_size != source.stat().st_size:
                    raise OSError("copied file size does not match source")
                os.replace(temporary, destination)
                totals["copied"] += 1
                totals["bytes"] += destination.stat().st_size
            except OSError as exc:
                totals["errors"] += 1
                self.stderr.write(f"Copy failed for {product.source_reference}: {exc}")
                if temporary.exists():
                    temporary.unlink()

        self.stdout.write(self.style.SUCCESS(
            "Product image sync complete: "
            f"products={totals['products']}, copied={totals['copied']}, cached={totals['cached']}, "
            f"no_asset={totals['no_asset']}, missing_source={totals['missing_source']}, "
            f"unsupported={totals['unsupported']}, errors={totals['errors']}, "
            f"copied_mib={totals['bytes'] / 1024 / 1024:.2f}, cache={cache_directory}"
        ))
