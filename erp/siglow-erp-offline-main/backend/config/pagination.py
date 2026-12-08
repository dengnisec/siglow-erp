from rest_framework.pagination import PageNumberPagination


class ERPPageNumberPagination(PageNumberPagination):
    """Client-selectable, bounded pagination for ERP list endpoints."""

    page_size = 50
    page_size_query_param = "page_size"
    max_page_size = 200
